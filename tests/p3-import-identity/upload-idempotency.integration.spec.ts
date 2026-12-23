import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { AmqpMessageBusAdapter, OutboxRelay } from '@bankrec/common';
import { QUEUES, ROUTING_KEYS, commandMessageId } from '@bankrec/contracts';
import bcrypt from 'bcryptjs';
import type { Pool } from 'pg';
import request from 'supertest';
import { buildMultiSheetXlsxBuffer } from '../../apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.fixture.js';
import {
  cleanupImportJobs,
  createIdentityTestPool,
  createImportTestPool,
  deleteS3Object,
  getRabbitMqUrl,
  issueBearerToken,
  loadTestEnv,
  readS3ObjectBytes,
  startIdentityApp,
  startImportApp,
  uniqueId,
  type StartedHttpApp,
} from './test-helpers.js';

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

describe('Import Service Upload, Idempotency & Duplicate Integration (P3-03, P3-04: AC-6..AC-13)', () => {
  let identityPool: Pool;
  let importPool: Pool;
  let identity: StartedHttpApp;
  let importApp: StartedHttpApp;
  let tokenA: string;
  let tokenB: string;
  let clientA: string;
  let clientB: string;
  const createdJobIds: string[] = [];
  const createdS3Keys: string[] = [];

  beforeAll(async () => {
    loadTestEnv();
    identityPool = createIdentityTestPool();
    importPool = createImportTestPool();
    identity = await startIdentityApp();

    clientA = uniqueId('upload-client-a');
    clientB = uniqueId('upload-client-b');
    const hash = await bcrypt.hash('secret-abc', 4);
    for (const id of [clientA, clientB]) {
      await identityPool.query(
        `INSERT INTO identity.oauth_clients (client_id, client_secret_hash, scopes, active)
         VALUES ($1, $2, $3::text[], true)`,
        [id, hash, ['imports:write', 'imports:read']],
      );
    }

    tokenA = await issueBearerToken(identity.baseUrl, clientA, 'secret-abc');
    tokenB = await issueBearerToken(identity.baseUrl, clientB, 'secret-abc');

    importApp = await startImportApp({
      JWKS_URI: `${identity.baseUrl}/.well-known/jwks.json`,
      MAX_FILE_SIZE: '204800', // 200 KiB for fast 413 testing while supporting XLSX
      RATE_LIMIT_MAX: '50',
      RATE_LIMIT_WINDOW_MS: '60000',
      ENABLE_WORKERS: 'false',
    });
  });

  afterAll(async () => {
    await cleanupImportJobs(importPool, createdJobIds);
    for (const key of createdS3Keys) {
      await deleteS3Object(key);
    }
    await identityPool.query(
      'DELETE FROM identity.oauth_clients WHERE client_id = ANY($1::text[])',
      [[clientA, clientB]],
    );
    await importApp.app.close();
    await identity.app.close();
    await importPool.end();
    await identityPool.end();
  });

  it('AC-6: streams valid CSV and XLSX uploads to S3 at imports/{jobId}/source with exact SHA-256 and fileSize', async () => {
    const csvPayload = Buffer.from(
      `date,content,amount,type\n21/03/2020 10:20:11,AC6-${randomUUID()},+100.000,Deposit\n`,
      'utf8',
    );

    const csvRes = await request(importApp.app.getHttpServer())
      .post('/v1/imports')
      .set('Authorization', `Bearer ${tokenA}`)
      .attach('file', csvPayload, 'transactions.csv');

    expect(csvRes.status).toBe(202);
    expect(csvRes.body.status).toBe('QUEUED');
    expect(csvRes.body.checksum).toBe(sha256Hex(csvPayload));
    expect(csvRes.body.fileSize).toBe(csvPayload.length);
    expect(csvRes.body.uploadedBy).toBe(clientA);
    expect(csvRes.body.fileName).toBe('transactions.csv');

    const csvJobId = csvRes.body.jobId as string;
    const csvKey = `imports/${csvJobId}/source`;
    createdJobIds.push(csvJobId);
    createdS3Keys.push(csvKey);

    const storedCsv = await readS3ObjectBytes(csvKey);
    expect(storedCsv).not.toBeNull();
    expect(storedCsv?.equals(csvPayload)).toBe(true);

    // Valid XLSX streaming upload
    const xlsxPayload = await buildMultiSheetXlsxBuffer(2);

    const xlsxRes = await request(importApp.app.getHttpServer())
      .post('/v1/imports')
      .set('Authorization', `Bearer ${tokenA}`)
      .attach('file', xlsxPayload, 'ledger.xlsx');

    expect(xlsxRes.status).toBe(202);
    expect(xlsxRes.body.checksum).toBe(sha256Hex(xlsxPayload));
    expect(xlsxRes.body.fileSize).toBe(xlsxPayload.length);

    const xlsxJobId = xlsxRes.body.jobId as string;
    const xlsxKey = `imports/${xlsxJobId}/source`;
    createdJobIds.push(xlsxJobId);
    createdS3Keys.push(xlsxKey);

    const storedXlsx = await readS3ObjectBytes(xlsxKey);
    expect(storedXlsx?.equals(xlsxPayload)).toBe(true);
  });

  it('AC-7: rejects legacy .xls, PDF, and binary payloads by magic bytes with 415 problem+json and leaves no orphan job', async () => {
    const beforeCount = Number(
      (
        await importPool.query<{ c: string }>(
          'SELECT COUNT(*) AS c FROM import.jobs WHERE uploaded_by = $1',
          [clientA],
        )
      ).rows[0]?.c ?? '0',
    );

    const legacyXls = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.alloc(128, 0x20),
    ]);
    const pdfPayload = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n' + 'a'.repeat(100));
    const nulBinary = Buffer.from([0x64, 0x61, 0x74, 0x65, 0x00, 0x01, 0x02, 0x03, 0x04]);

    for (const [name, payload] of [
      ['legacy.xlsx', legacyXls],
      ['statement.csv', pdfPayload],
      ['corrupt.csv', nulBinary],
    ] as const) {
      const res = await request(importApp.app.getHttpServer())
        .post('/v1/imports')
        .set('Authorization', `Bearer ${tokenA}`)
        .attach('file', payload, name);
      expect(res.status).toBe(415);
      expect(res.headers['content-type']).toContain('application/problem+json');
    }

    const afterCount = Number(
      (
        await importPool.query<{ c: string }>(
          'SELECT COUNT(*) AS c FROM import.jobs WHERE uploaded_by = $1',
          [clientA],
        )
      ).rows[0]?.c ?? '0',
    );
    expect(afterCount).toBe(beforeCount);
  });

  it('AC-8: aborts upload exceeding MAX_FILE_SIZE with 413 problem+json and leaves no UPLOADING/QUEUED job', async () => {
    const beforeCount = Number(
      (
        await importPool.query<{ c: string }>(
          'SELECT COUNT(*) AS c FROM import.jobs WHERE uploaded_by = $1',
          [clientA],
        )
      ).rows[0]?.c ?? '0',
    );

    // 250 KiB > 200 KiB MAX_FILE_SIZE configured in this test app
    const oversized = Buffer.from(
      'date,content,amount,type\n' +
        '21/03/2020 10:20:11,oversized,+100.000,Deposit\n'.repeat(6000),
      'utf8',
    );
    expect(oversized.length).toBeGreaterThan(204800);

    const res = await request(importApp.app.getHttpServer())
      .post('/v1/imports')
      .set('Authorization', `Bearer ${tokenA}`)
      .attach('file', oversized, 'too-big.csv');

    expect(res.status).toBe(413);
    expect(res.headers['content-type']).toContain('application/problem+json');

    const afterCount = Number(
      (
        await importPool.query<{ c: string }>(
          'SELECT COUNT(*) AS c FROM import.jobs WHERE uploaded_by = $1',
          [clientA],
        )
      ).rows[0]?.c ?? '0',
    );
    expect(afterCount).toBe(beforeCount);
  });

  it('AC-9: enforces per-client 429 rate limiting with Retry-After while leaving other clients unaffected', async () => {
    await importPool.query('DELETE FROM import.upload_rate_limits WHERE client_id IN ($1, $2)', [
      clientA,
      clientB,
    ]);
    const rateLimitedApp = await startImportApp({
      JWKS_URI: `${identity.baseUrl}/.well-known/jwks.json`,
      RATE_LIMIT_MAX: '2',
      RATE_LIMIT_WINDOW_MS: '60000',
      ENABLE_WORKERS: 'false',
    });

    try {
      const server = rateLimitedApp.app.getHttpServer();
      for (let i = 0; i < 2; i++) {
        const csv = Buffer.from(
          `date,content,amount,type\n21/03/2020 10:20:11,RL-${randomUUID()},+10.000,Deposit\n`,
        );
        const okRes = await request(server)
          .post('/v1/imports')
          .set('Authorization', `Bearer ${tokenA}`)
          .attach('file', csv, `rl-${i}.csv`);
        expect(okRes.status).toBe(202);
        createdJobIds.push(okRes.body.jobId as string);
        createdS3Keys.push(`imports/${okRes.body.jobId as string}/source`);
      }

      // 3rd request from clientA -> 429
      const csv3 = Buffer.from(
        `date,content,amount,type\n21/03/2020 10:20:11,RL-${randomUUID()},+10.000,Deposit\n`,
      );
      const blockedRes = await request(server)
        .post('/v1/imports')
        .set('Authorization', `Bearer ${tokenA}`)
        .attach('file', csv3, 'rl-3.csv');
      expect(blockedRes.status).toBe(429);
      expect(blockedRes.headers['content-type']).toContain('application/problem+json');
      expect(Number(blockedRes.headers['retry-after'])).toBeGreaterThanOrEqual(1);

      // clientB is unaffected -> 202
      const clientBRes = await request(server)
        .post('/v1/imports')
        .set('Authorization', `Bearer ${tokenB}`)
        .attach('file', csv3, 'rl-b.csv');
      expect(clientBRes.status).toBe(202);
      createdJobIds.push(clientBRes.body.jobId as string);
      createdS3Keys.push(`imports/${clientBRes.body.jobId as string}/source`);
    } finally {
      await importPool.query('DELETE FROM import.upload_rate_limits WHERE client_id IN ($1, $2)', [
        clientA,
        clientB,
      ]);
      await rateLimitedApp.app.close();
    }
  });

  it('AC-10: handles Idempotency-Key replay (200 + Idempotent-Replayed: true), checksum mismatch (422), and in-progress (409)', async () => {
    const key = randomUUID();
    const file1 = Buffer.from(
      `date,content,amount,type\n21/03/2020 10:20:11,IDEMP-${randomUUID()},+100.000,Deposit\n`,
    );
    const file2 = Buffer.from(
      `date,content,amount,type\n21/03/2020 10:20:11,DIFF-${randomUUID()},+200.000,Deposit\n`,
    );

    const server = importApp.app.getHttpServer();

    const first = await request(server)
      .post('/v1/imports')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('Idempotency-Key', key)
      .attach('file', file1, 'idemp.csv');
    expect(first.status).toBe(202);
    const jobId = first.body.jobId as string;
    createdJobIds.push(jobId);
    createdS3Keys.push(`imports/${jobId}/source`);

    // Same key + same file -> 200 replay with header
    const replay = await request(server)
      .post('/v1/imports')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('Idempotency-Key', key)
      .attach('file', file1, 'idemp.csv');
    expect(replay.status).toBe(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.jobId).toBe(jobId);

    // Same key + different file -> 422
    const mismatch = await request(server)
      .post('/v1/imports')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('Idempotency-Key', key)
      .attach('file', file2, 'other.csv');
    expect(mismatch.status).toBe(422);
    expect(mismatch.headers['content-type']).toContain('application/problem+json');

    // In-progress UPLOADING key -> 409
    const inProgressKey = randomUUID();
    const uploadingId = randomUUID();
    createdJobIds.push(uploadingId);
    await importPool.query(
      `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, idempotency_key)
       VALUES ($1, 'busy.csv', 0, $2, $3, 'UPLOADING', $4, $5)`,
      [uploadingId, '0'.repeat(64), `imports/${uploadingId}/source`, clientA, inProgressKey],
    );

    const conflict = await request(server)
      .post('/v1/imports')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('Idempotency-Key', inProgressKey)
      .attach('file', file1, 'busy.csv');
    expect(conflict.status).toBe(409);
    expect(conflict.headers['content-type']).toContain('application/problem+json');
  });

  it('AC-11: detects duplicate file checksums (including FAILED jobs that wrote rows) -> 201 AWAITING_CONFIRMATION with duplicateOf', async () => {
    const dupCsv = Buffer.from(
      `date,content,amount,type\n21/03/2020 10:20:11,DUP-${randomUUID()},+500.000,Deposit\n`,
    );
    const server = importApp.app.getHttpServer();

    // Seed an earlier FAILED job with valid_rows = 3 and same checksum
    const earlierId = randomUUID();
    createdJobIds.push(earlierId);
    await importPool.query(
      `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, valid_rows, invalid_rows, failure_reason)
       VALUES ($1, 'earlier-failed.csv', $2, $3, $4, 'FAILED', $5, 3, 1, 'DELIVERY_LIMIT_EXCEEDED')`,
      [earlierId, dupCsv.length, sha256Hex(dupCsv), `imports/${earlierId}/source`, clientA],
    );

    const res = await request(server)
      .post('/v1/imports')
      .set('Authorization', `Bearer ${tokenA}`)
      .attach('file', dupCsv, 'reupload.csv');

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      jobId: expect.any(String),
      status: 'AWAITING_CONFIRMATION',
      message: 'This file has already been imported',
      duplicateOf: {
        jobId: earlierId,
        fileName: 'earlier-failed.csv',
        validRows: 3,
      },
    });

    const dupJobId = res.body.jobId as string;
    createdJobIds.push(dupJobId);
    createdS3Keys.push(`imports/${dupJobId}/source`);

    // Must NOT enqueue an outbox command while AWAITING_CONFIRMATION
    const outbox = await importPool.query(
      `SELECT id FROM import.outbox WHERE payload->>'correlationId' = $1`,
      [dupJobId],
    );
    expect(outbox.rowCount).toBe(0);
  });

  it('P7-11 AC-8 retains the global duplicate summary and uploader-scoped job lookup', async () => {
    const csv = Buffer.from(
      `date,content,amount,type\n21/03/2020 10:20:11,DUP-POLICY-${randomUUID()},+500.000,Deposit\n`,
    );
    const server = importApp.app.getHttpServer();
    const prior = await request(server)
      .post('/v1/imports')
      .set('Authorization', `Bearer ${tokenA}`)
      .attach('file', csv, 'prior.csv');
    expect(prior.status).toBe(202);
    const priorId = prior.body.jobId as string;
    createdJobIds.push(priorId);
    createdS3Keys.push(`imports/${priorId}/source`);

    const key = randomUUID();
    const uploadAsOtherClient = () =>
      request(server)
        .post('/v1/imports')
        .set('Authorization', `Bearer ${tokenB}`)
        .set('Idempotency-Key', key)
        .attach('file', csv, 'duplicate.csv');

    const warning = await uploadAsOtherClient();
    expect(warning.status).toBe(201);
    const duplicateId = warning.body.jobId as string;
    createdJobIds.push(duplicateId);
    createdS3Keys.push(`imports/${duplicateId}/source`);
    expect(warning.body.duplicateOf).toEqual({
      jobId: priorId,
      fileName: 'prior.csv',
      validRows: 0,
    });

    const replay = await uploadAsOtherClient();
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(warning.body);

    await request(server)
      .get(`/v1/imports/${priorId}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(404);
    await request(server)
      .get(`/v1/imports/${priorId}/errors`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(404);
    await request(server)
      .post(`/v1/imports/${priorId}/confirm`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(404);
    await request(server)
      .get(`/v1/imports/${duplicateId}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);

    // R-9: Client B can confirm its own duplicate job into QUEUED.
    const confirmed = await request(server)
      .post(`/v1/imports/${duplicateId}/confirm`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(confirmed.status).toBe(202);
    expect(confirmed.body.jobId).toBe(duplicateId);
    expect(confirmed.body.status).toBe('QUEUED');
  });

  it('AC-12: serializes concurrent uploads of the same novel file under pg_advisory_xact_lock (1x 202 QUEUED, 1x 201 AWAITING_CONFIRMATION)', async () => {
    const sharedCsv = Buffer.from(
      `date,content,amount,type\n21/03/2020 10:20:11,CONCURRENT-${randomUUID()},+300.000,Deposit\n`,
    );
    const server = importApp.app.getHttpServer();

    const [res1, res2] = await Promise.all([
      request(server)
        .post('/v1/imports')
        .set('Authorization', `Bearer ${tokenA}`)
        .attach('file', sharedCsv, 'race1.csv'),
      request(server)
        .post('/v1/imports')
        .set('Authorization', `Bearer ${tokenA}`)
        .attach('file', sharedCsv, 'race2.csv'),
    ]);

    const results = [res1, res2];
    for (const r of results) {
      createdJobIds.push(r.body.jobId as string);
      createdS3Keys.push(`imports/${r.body.jobId as string}/source`);
    }

    const statuses = results.map((r) => r.status).sort((a, b) => a - b);
    expect(statuses).toEqual([201, 202]);

    const queuedRes = results.find((r) => r.status === 202);
    const dupRes = results.find((r) => r.status === 201);
    expect(queuedRes?.body.status).toBe('QUEUED');
    expect(dupRes?.body.status).toBe('AWAITING_CONFIRMATION');
    expect(dupRes?.body.duplicateOf.jobId).toBe(queuedRes?.body.jobId);
  });

  it('AC-13: writes deterministic uuidv5 command to import.outbox atomically and OutboxRelay publishes to RabbitMQ', async () => {
    const csv = Buffer.from(
      `date,content,amount,type\n21/03/2020 10:20:11,OUTBOX-${randomUUID()},+400.000,Deposit\n`,
    );
    const res = await request(importApp.app.getHttpServer())
      .post('/v1/imports')
      .set('Authorization', `Bearer ${tokenA}`)
      .attach('file', csv, 'outbox.csv');

    expect(res.status).toBe(202);
    const jobId = res.body.jobId as string;
    createdJobIds.push(jobId);
    createdS3Keys.push(`imports/${jobId}/source`);

    const expectedMessageId = commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 1);

    const outboxBefore = await importPool.query<{
      id: string;
      routing_key: string;
      published_at: Date | null;
      payload: Record<string, unknown>;
    }>('SELECT id, routing_key, published_at, payload FROM import.outbox WHERE id = $1', [
      expectedMessageId,
    ]);
    expect(outboxBefore.rowCount).toBe(1);
    expect(outboxBefore.rows[0]?.routing_key).toBe(ROUTING_KEYS.PROCESS_REQUESTED);
    expect(outboxBefore.rows[0]?.published_at).toBeNull();

    // Run OutboxRelay against live RabbitMQ and verify publication + published_at stamp
    const bus = new AmqpMessageBusAdapter({ url: getRabbitMqUrl() });
    await bus.connect();
    await bus.assertTopology();

    const received = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for command')), 10_000);
      void bus.consume({ queue: QUEUES.IMPORT_COMMANDS, prefetch: 5 }, async (msg) => {
        const body = JSON.parse(msg.content.toString('utf8')) as Record<string, unknown>;
        msg.ack();
        if (body['messageId'] === expectedMessageId) {
          clearTimeout(timeout);
          resolve(body);
        }
      });
    });

    try {
      const relay = new OutboxRelay({
        schema: 'import',
        pool: importPool,
        messageBus: bus,
        batchSize: 50,
      });
      const published = await relay.pollOnce();
      expect(published).toBeGreaterThanOrEqual(1);

      const envelope = await received;
      expect(envelope['messageId']).toBe(expectedMessageId);
      expect(envelope['type']).toBe(ROUTING_KEYS.PROCESS_REQUESTED);
      expect(envelope['correlationId']).toBe(jobId);

      const outboxAfter = await importPool.query<{ published_at: Date | null }>(
        'SELECT published_at FROM import.outbox WHERE id = $1',
        [expectedMessageId],
      );
      expect(outboxAfter.rows[0]?.published_at).not.toBeNull();
    } finally {
      await bus.close();
    }
  });
});
