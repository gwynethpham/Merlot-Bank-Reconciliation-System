import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ProblemDetailsExceptionFilter } from '@bankrec/common';
import { CursorPagedErrorRowsDtoSchema } from '@bankrec/contracts';
import { Test } from '@nestjs/testing';
import bcrypt from 'bcryptjs';
import type { Pool } from 'pg';
import request from 'supertest';
import { IMPORT_REAPER_TOKEN } from '../../apps/import-service/src/app.module.js';
import type { ImportReaperJob } from '../../apps/import-service/src/interface/jobs/reaper.js';
import {
  ROW_ERRORS_READER_TOKEN,
  RowErrorsReader,
} from '../../apps/processing-service/src/infrastructure/postgres/row-errors.reader.js';
import { InternalErrorsController } from '../../apps/processing-service/src/interface/http/internal-errors.controller.js';
import {
  INTERNAL_TOKEN_VALUE,
  InternalTokenGuard,
} from '../../apps/processing-service/src/interface/http/internal-token.guard.js';
import {
  cleanupImportJobs,
  createIdentityTestPool,
  createImportTestPool,
  createLedgerTestPool,
  deleteS3Object,
  ensureS3Bucket,
  issueBearerToken,
  loadTestEnv,
  putS3Object,
  readS3ObjectBytes,
  startIdentityApp,
  startImportApp,
  uniqueId,
  type StartedHttpApp,
} from './test-helpers.js';

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

describe('Import Service Reaper & Error Report Proxy Integration (P3-07, P3-08: AC-20..AC-23)', () => {
  let identityPool: Pool;
  let importPool: Pool;
  let ledgerPool: Pool;
  let identity: StartedHttpApp;
  let processingApp: StartedHttpApp;
  let importApp: StartedHttpApp;
  let clientA: string;
  let clientB: string;
  let tokenA: string;
  let tokenB: string;
  const createdImportJobIds: string[] = [];
  const createdLedgerJobIds: string[] = [];
  const createdS3Keys: string[] = [];

  beforeAll(async () => {
    loadTestEnv();
    await ensureS3Bucket();
    identityPool = createIdentityTestPool();
    importPool = createImportTestPool();
    ledgerPool = createLedgerTestPool();

    identity = await startIdentityApp();

    clientA = uniqueId('reaper-client-a');
    clientB = uniqueId('reaper-client-b');
    const hash = await bcrypt.hash('secret-reap', 4);
    for (const id of [clientA, clientB]) {
      await identityPool.query(
        `INSERT INTO identity.oauth_clients (client_id, client_secret_hash, scopes, active)
         VALUES ($1, $2, $3::text[], true)`,
        [id, hash, ['imports:write', 'imports:read']],
      );
    }

    tokenA = await issueBearerToken(identity.baseUrl, clientA, 'secret-reap');
    tokenB = await issueBearerToken(identity.baseUrl, clientB, 'secret-reap');

    const internalToken = 'test-p3-internal-token-secret';

    // Start real Processing Service InternalErrorsController HTTP app against ledgerPool
    @Module({
      controllers: [InternalErrorsController],
      providers: [
        { provide: APP_FILTER, useClass: ProblemDetailsExceptionFilter },
        { provide: INTERNAL_TOKEN_VALUE, useValue: internalToken },
        InternalTokenGuard,
        { provide: ROW_ERRORS_READER_TOKEN, useValue: new RowErrorsReader(ledgerPool) },
      ],
    })
    class ProcessingInternalHttpModule {}

    const procMod = await Test.createTestingModule({
      imports: [ProcessingInternalHttpModule],
    }).compile();
    const procApp = procMod.createNestApplication();
    await procApp.listen(0, '127.0.0.1');
    const procAddr = procApp.getHttpServer().address() as AddressInfo;
    processingApp = { app: procApp, baseUrl: `http://127.0.0.1:${procAddr.port}` };

    importApp = await startImportApp({
      JWKS_URI: `${identity.baseUrl}/.well-known/jwks.json`,
      PROCESSING_SERVICE_URL: processingApp.baseUrl,
      INTERNAL_API_TOKEN: internalToken,
      UPLOAD_TIMEOUT_MS: '1800000',
      IDEMPOTENCY_TTL_MS: '86400000',
      ENABLE_WORKERS: 'false',
    });
  });

  afterAll(async () => {
    await importApp.app.close();
    await processingApp.app.close();
    await identity.app.close();

    await cleanupImportJobs(importPool, createdImportJobIds);
    if (createdLedgerJobIds.length > 0) {
      await ledgerPool.query('DELETE FROM ledger.row_errors WHERE job_id = ANY($1::uuid[])', [
        createdLedgerJobIds,
      ]);
      await ledgerPool.query('DELETE FROM ledger.processing_jobs WHERE job_id = ANY($1::uuid[])', [
        createdLedgerJobIds,
      ]);
    }
    for (const key of createdS3Keys) {
      await deleteS3Object(key);
    }
    await identityPool.query(
      'DELETE FROM identity.oauth_clients WHERE client_id = ANY($1::text[])',
      [[clientA, clientB]],
    );
    await ledgerPool.end();
    await importPool.end();
    await identityPool.end();
  });

  it('AC-20 & AC-21: reaper marks stale UPLOADING jobs FAILED(UPLOAD_ABORTED) + deletes S3 object, and expires >24h idempotency keys', async () => {
    const staleId = randomUUID();
    const freshId = randomUUID();
    const oldIdempId = randomUUID();
    const recentIdempId = randomUUID();
    createdImportJobIds.push(staleId, freshId, oldIdempId, recentIdempId);

    const staleKey = `imports/${staleId}/source`;
    const freshKey = `imports/${freshId}/source`;
    createdS3Keys.push(staleKey, freshKey);

    await putS3Object(staleKey, Buffer.from('partial-stale-upload'));
    await putS3Object(freshKey, Buffer.from('partial-fresh-upload'));

    // Stale UPLOADING (45 min old > 30 min)
    await importPool.query(
      `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, idempotency_key, updated_at)
       VALUES ($1, 'stale.csv', 0, $2, $3, 'UPLOADING', $4, $5, now() - interval '45 minutes')`,
      [staleId, '0'.repeat(64), staleKey, clientA, randomUUID()],
    );

    // Fresh UPLOADING (1 min old < 30 min)
    await importPool.query(
      `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, idempotency_key, updated_at)
       VALUES ($1, 'fresh.csv', 0, $2, $3, 'UPLOADING', $4, $5, now() - interval '1 minute')`,
      [freshId, '0'.repeat(64), freshKey, clientA, randomUUID()],
    );

    // Finalized job with >24h idempotency key (25 hours old)
    const oldKey = randomUUID();
    await importPool.query(
      `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, idempotency_key, created_at)
       VALUES ($1, 'old.csv', 10, $2, $3, 'COMPLETED', $4, $5, now() - interval '25 hours')`,
      [
        oldIdempId,
        sha256Hex(Buffer.from(oldIdempId)),
        `imports/${oldIdempId}/source`,
        clientA,
        oldKey,
      ],
    );

    // Finalized job with recent idempotency key (2 hours old)
    const recentKey = randomUUID();
    await importPool.query(
      `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, idempotency_key, created_at)
       VALUES ($1, 'recent.csv', 10, $2, $3, 'COMPLETED', $4, $5, now() - interval '2 hours')`,
      [
        recentIdempId,
        sha256Hex(Buffer.from(recentIdempId)),
        `imports/${recentIdempId}/source`,
        clientA,
        recentKey,
      ],
    );

    const reaper = importApp.app.get<ImportReaperJob>(IMPORT_REAPER_TOKEN);
    const sweep = await reaper.runOnce();
    expect(sweep.lockAcquired).toBe(true);
    expect(sweep.reapedUploadingCount).toBeGreaterThanOrEqual(1);
    expect(sweep.expiredIdempotencyKeysCount).toBeGreaterThanOrEqual(1);

    // Verify stale job transitioned to FAILED(UPLOAD_ABORTED) + S3 object deleted
    const staleRow = await importPool.query<{
      status: string;
      failure_reason: string | null;
      idempotency_key: string | null;
    }>('SELECT status, failure_reason, idempotency_key FROM import.jobs WHERE id = $1', [staleId]);
    expect(staleRow.rows[0]).toEqual({
      status: 'FAILED',
      failure_reason: 'UPLOAD_ABORTED',
      idempotency_key: null,
    });
    expect(await readS3ObjectBytes(staleKey)).toBeNull();

    // Fresh UPLOADING untouched + S3 object still exists
    const freshRow = await importPool.query<{ status: string }>(
      'SELECT status FROM import.jobs WHERE id = $1',
      [freshId],
    );
    expect(freshRow.rows[0]?.status).toBe('UPLOADING');
    expect(await readS3ObjectBytes(freshKey)).not.toBeNull();

    // >24h idempotency key cleared; recent key preserved
    const oldRow = await importPool.query<{ idempotency_key: string | null }>(
      'SELECT idempotency_key FROM import.jobs WHERE id = $1',
      [oldIdempId],
    );
    expect(oldRow.rows[0]?.idempotency_key).toBeNull();

    const recentRow = await importPool.query<{ idempotency_key: string | null }>(
      'SELECT idempotency_key FROM import.jobs WHERE id = $1',
      [recentIdempId],
    );
    expect(recentRow.rows[0]?.idempotency_key).toBe(recentKey);
  });

  it('AC-22 & AC-23: proxies paged JSON errors and streams formula-guarded CSV with raw amount via internal HTTP', async () => {
    const jobId = randomUUID();
    createdImportJobIds.push(jobId);
    createdLedgerJobIds.push(jobId);

    // Seed job in import.jobs (owned by clientA) and ledger.processing_jobs + ledger.row_errors
    await importPool.query(
      `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, valid_rows, invalid_rows)
       VALUES ($1, 'errors-report.csv', 512, $2, $3, 'COMPLETED_WITH_ERRORS', $4, 10, 3)`,
      [jobId, sha256Hex(Buffer.from(jobId)), `imports/${jobId}/source`, clientA],
    );

    await ledgerPool.query(
      `INSERT INTO ledger.processing_jobs (job_id, file_name, status, attempt, command_message_id, valid_rows, invalid_rows)
       VALUES ($1, 'errors-report.csv', 'COMPLETED_WITH_ERRORS', 1, $2, 10, 3)`,
      [jobId, randomUUID()],
    );

    const errorSeed = [
      {
        sheetNo: 1,
        sheetName: null,
        rowNo: 2,
        rawData: {
          date: '31/02/2020 10:20:11',
          content: '=SUM(A1:A2)',
          amount: '+100.000',
          type: 'Withdraw',
        },
        errors: [
          { field: 'date', code: 'INVALID_DATE', message: 'Invalid calendar date' },
          { field: 'amount', code: 'SIGN_TYPE_MISMATCH', message: 'Sign mismatches type' },
        ],
      },
      {
        sheetNo: 1,
        sheetName: null,
        rowNo: 3,
        rawData: {
          date: '21/03/2020 10:20:11',
          content: '-2+3',
          amount: '-50.000',
          type: 'Deposit',
        },
        errors: [{ field: 'amount', code: 'SIGN_TYPE_MISMATCH', message: 'Sign mismatches type' }],
      },
      {
        sheetNo: 2,
        sheetName: 'Sheet2',
        rowNo: 4,
        rawData: {
          date: '21/03/2020 10:20:11',
          content: '@cmd',
          amount: '0',
          type: 'Deposit',
        },
        errors: [{ field: 'amount', code: 'INVALID_AMOUNT', message: 'Zero is invalid' }],
      },
    ];

    for (const row of errorSeed) {
      await ledgerPool.query(
        `INSERT INTO ledger.row_errors (job_id, sheet_no, sheet_name, row_no, raw_data, errors)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`,
        [
          jobId,
          row.sheetNo,
          row.sheetName,
          row.rowNo,
          JSON.stringify(row.rawData),
          JSON.stringify(row.errors),
        ],
      );
    }

    const server = importApp.app.getHttpServer();

    // Non-owner -> 404
    const nonOwner = await request(server)
      .get(`/v1/imports/${jobId}/errors`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(nonOwner.status).toBe(404);

    // AC-22 & P7-16 (R-9): Paged JSON proxy returns fileName and conforms to CursorPagedErrorRowsDtoSchema
    const page1 = await request(server)
      .get(`/v1/imports/${jobId}/errors?limit=2`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(page1.status).toBe(200);
    const parsedPage1 = CursorPagedErrorRowsDtoSchema.parse(page1.body);
    expect(parsedPage1.jobId).toBe(jobId);
    expect(parsedPage1.fileName).toBe('errors-report.csv');
    expect(parsedPage1.items).toHaveLength(2);
    expect(parsedPage1.items[0]?.rowNo).toBe(2);
    expect(parsedPage1.items[1]?.rowNo).toBe(3);
    expect(typeof parsedPage1.nextCursor).toBe('string');

    const page2 = await request(server)
      .get(
        `/v1/imports/${jobId}/errors?limit=2&cursor=${encodeURIComponent(parsedPage1.nextCursor as string)}`,
      )
      .set('Authorization', `Bearer ${tokenA}`);
    expect(page2.status).toBe(200);
    const parsedPage2 = CursorPagedErrorRowsDtoSchema.parse(page2.body);
    expect(parsedPage2.fileName).toBe('errors-report.csv');
    expect(parsedPage2.items).toHaveLength(1);
    expect(parsedPage2.items[0]?.sheetNo).toBe(2);
    expect(parsedPage2.items[0]?.rowNo).toBe(4);
    expect(parsedPage2.nextCursor).toBeNull();

    // AC-23: Streamed CSV report with formula-injection guard & raw amount sign
    const csvRes = await request(server)
      .get(`/v1/imports/${jobId}/errors?format=csv`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.headers['content-disposition']).toBe(
      `attachment; filename="errors-${jobId}.csv"`,
    );

    const lines = csvRes.text.trimEnd().split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('date,content,amount,type,error_codes,error_message');
    expect(lines[1]).toBe(
      `31/02/2020 10:20:11,'=SUM(A1:A2),+100.000,Withdraw,INVALID_DATE;SIGN_TYPE_MISMATCH,date: Invalid calendar date; amount: Sign mismatches type`,
    );
    expect(lines[2]).toBe(
      `21/03/2020 10:20:11,'-2+3,-50.000,Deposit,SIGN_TYPE_MISMATCH,amount: Sign mismatches type`,
    );
    expect(lines[3]).toBe(
      `21/03/2020 10:20:11,'@cmd,0,Deposit,INVALID_AMOUNT,amount: Zero is invalid`,
    );
  });
});
