import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { AmqpMessageBusAdapter } from '@bankrec/common';
import { EXCHANGES, ROUTING_KEYS, commandMessageId } from '@bankrec/contracts';
import bcrypt from 'bcryptjs';
import type { Pool } from 'pg';
import request from 'supertest';
import {
  cleanupImportJobs,
  createIdentityTestPool,
  createImportTestPool,
  deleteS3Object,
  getRabbitMqUrl,
  issueBearerToken,
  loadTestEnv,
  startIdentityApp,
  startImportApp,
  uniqueId,
  type StartedHttpApp,
} from './test-helpers.js';

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

async function waitFor<T>(
  check: () => Promise<T | null>,
  timeoutMs = 10_000,
  intervalMs = 100,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await check();
    if (val !== null) {
      return val;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe('Import Service Job Lifecycle & Event Consumer Integration (P3-05, P3-06: AC-14..AC-19)', () => {
  let identityPool: Pool;
  let importPool: Pool;
  let identity: StartedHttpApp;
  let importApp: StartedHttpApp;
  let clientA: string;
  let clientB: string;
  let tokenA: string;
  let tokenB: string;
  const createdJobIds: string[] = [];
  const createdS3Keys: string[] = [];
  const createdInboxIds: string[] = [];

  beforeAll(async () => {
    loadTestEnv();
    identityPool = createIdentityTestPool();
    importPool = createImportTestPool();
    identity = await startIdentityApp();

    clientA = uniqueId('lifecycle-client-a');
    clientB = uniqueId('lifecycle-client-b');
    const hash = await bcrypt.hash('secret-life', 4);
    for (const id of [clientA, clientB]) {
      await identityPool.query(
        `INSERT INTO identity.oauth_clients (client_id, client_secret_hash, scopes, active)
         VALUES ($1, $2, $3::text[], true)`,
        [id, hash, ['imports:write', 'imports:read']],
      );
    }

    tokenA = await issueBearerToken(identity.baseUrl, clientA, 'secret-life');
    tokenB = await issueBearerToken(identity.baseUrl, clientB, 'secret-life');

    importApp = await startImportApp({
      JWKS_URI: `${identity.baseUrl}/.well-known/jwks.json`,
      ENABLE_WORKERS: 'true',
      OUTBOX_POLL_MS: '60000', // Keep outbox rows inspectable during lifecycle assertions
      REAPER_INTERVAL_MS: '60000',
    });
  });

  afterAll(async () => {
    await importApp.app.close();
    await identity.app.close();
    await cleanupImportJobs(importPool, createdJobIds, createdInboxIds);
    for (const key of createdS3Keys) {
      await deleteS3Object(key);
    }
    await identityPool.query(
      'DELETE FROM identity.oauth_clients WHERE client_id = ANY($1::text[])',
      [[clientA, clientB]],
    );
    await importPool.end();
    await identityPool.end();
  });

  it('AC-14: returns 200 JobStatusDto to owner, 404 to other clients or unknown IDs, and 400 for invalid UUID', async () => {
    const csv = Buffer.from(
      `date,content,amount,type\n21/03/2020 10:20:11,AC14-${randomUUID()},+100.000,Deposit\n`,
    );
    const server = importApp.app.getHttpServer();
    const upload = await request(server)
      .post('/v1/imports')
      .set('Authorization', `Bearer ${tokenA}`)
      .attach('file', csv, 'owner.csv');
    expect(upload.status).toBe(202);
    const jobId = upload.body.jobId as string;
    createdJobIds.push(jobId);
    createdS3Keys.push(`imports/${jobId}/source`);

    const ownerGet = await request(server)
      .get(`/v1/imports/${jobId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(ownerGet.status).toBe(200);
    expect(ownerGet.body.jobId).toBe(jobId);
    expect(ownerGet.body.uploadedBy).toBe(clientA);

    const nonOwnerGet = await request(server)
      .get(`/v1/imports/${jobId}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(nonOwnerGet.status).toBe(404);
    expect(nonOwnerGet.headers['content-type']).toContain('application/problem+json');

    const missingGet = await request(server)
      .get(`/v1/imports/${randomUUID()}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(missingGet.status).toBe(404);

    const invalidUuid = await request(server)
      .get('/v1/imports/not-a-uuid')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(invalidUuid.status).toBe(400);
  });

  it('AC-15: confirms AWAITING_CONFIRMATION -> QUEUED (202 + outbox), repeats idempotently (200), rejects CANCELLED (409)', async () => {
    const server = importApp.app.getHttpServer();
    const jobId = randomUUID();
    createdJobIds.push(jobId);
    await importPool.query(
      `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, attempt)
       VALUES ($1, 'dup-confirm.csv', 100, $2, $3, 'AWAITING_CONFIRMATION', $4, 1)`,
      [jobId, sha256Hex(Buffer.from(jobId)), `imports/${jobId}/source`, clientA],
    );

    // Non-owner cannot confirm -> 404
    const nonOwner = await request(server)
      .post(`/v1/imports/${jobId}/confirm`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(nonOwner.status).toBe(404);

    // First confirm -> 202 QUEUED + 1 outbox command
    const first = await request(server)
      .post(`/v1/imports/${jobId}/confirm`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(first.status).toBe(202);
    expect(first.body.status).toBe('QUEUED');

    const expectedCmdId = commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 1);
    const outboxAfterFirst = await importPool.query('SELECT id FROM import.outbox WHERE id = $1', [
      expectedCmdId,
    ]);
    expect(outboxAfterFirst.rowCount).toBe(1);

    // Second confirm -> 200 idempotent, still 1 outbox row
    const second = await request(server)
      .post(`/v1/imports/${jobId}/confirm`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('QUEUED');

    const outboxCount = await importPool.query(
      `SELECT id FROM import.outbox WHERE payload->>'correlationId' = $1`,
      [jobId],
    );
    expect(outboxCount.rowCount).toBe(1);

    // Confirm on CANCELLED job -> 409
    const cancelledId = randomUUID();
    createdJobIds.push(cancelledId);
    await importPool.query(
      `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, attempt)
       VALUES ($1, 'cancelled.csv', 100, $2, $3, 'CANCELLED', $4, 1)`,
      [cancelledId, sha256Hex(Buffer.from(cancelledId)), `imports/${cancelledId}/source`, clientA],
    );
    const invalidConfirm = await request(server)
      .post(`/v1/imports/${cancelledId}/confirm`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(invalidConfirm.status).toBe(409);
  });

  it('AC-16: cancels AWAITING_CONFIRMATION -> CANCELLED (200), repeats idempotently (200), rejects QUEUED (409)', async () => {
    const server = importApp.app.getHttpServer();
    const jobId = randomUUID();
    createdJobIds.push(jobId);
    await importPool.query(
      `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, attempt)
       VALUES ($1, 'dup-cancel.csv', 100, $2, $3, 'AWAITING_CONFIRMATION', $4, 1)`,
      [jobId, sha256Hex(Buffer.from(jobId)), `imports/${jobId}/source`, clientA],
    );

    const first = await request(server)
      .post(`/v1/imports/${jobId}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('CANCELLED');
    expect(first.body.completedAt).not.toBeNull();

    const second = await request(server)
      .post(`/v1/imports/${jobId}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('CANCELLED');

    // Cancel on QUEUED -> 409
    const queuedId = randomUUID();
    createdJobIds.push(queuedId);
    await importPool.query(
      `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, attempt)
       VALUES ($1, 'queued.csv', 100, $2, $3, 'QUEUED', $4, 1)`,
      [queuedId, sha256Hex(Buffer.from(queuedId)), `imports/${queuedId}/source`, clientA],
    );
    const conflict = await request(server)
      .post(`/v1/imports/${queuedId}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(conflict.status).toBe(409);
  });

  it('AC-17: retries FAILED -> QUEUED with attempt+1 and new deterministic commandId, repeats idempotently, rejects COMPLETED/UPLOAD_ABORTED (409)', async () => {
    const server = importApp.app.getHttpServer();
    const failedId = randomUUID();
    createdJobIds.push(failedId);
    await importPool.query(
      `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, attempt, failure_reason, completed_at)
       VALUES ($1, 'failed.csv', 100, $2, $3, 'FAILED', $4, 1, 'DELIVERY_LIMIT_EXCEEDED', now())`,
      [failedId, sha256Hex(Buffer.from(failedId)), `imports/${failedId}/source`, clientA],
    );

    const first = await request(server)
      .post(`/v1/imports/${failedId}/retry`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(first.status).toBe(202);
    expect(first.body.status).toBe('QUEUED');
    expect(first.body.attempt).toBe(2);
    expect(first.body.failureReason).toBeNull();

    const cmd2Id = commandMessageId(failedId, ROUTING_KEYS.PROCESS_REQUESTED, 2);
    const outboxRow = await importPool.query('SELECT id FROM import.outbox WHERE id = $1', [
      cmd2Id,
    ]);
    expect(outboxRow.rowCount).toBe(1);

    // Repeating retry while QUEUED at attempt 2 returns 200 idempotently
    const repeat = await request(server)
      .post(`/v1/imports/${failedId}/retry`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(repeat.status).toBe(200);
    expect(repeat.body.attempt).toBe(2);

    // Retry on COMPLETED or UPLOAD_ABORTED -> 409
    const completedId = randomUUID();
    const abortedId = randomUUID();
    createdJobIds.push(completedId, abortedId);
    await importPool.query(
      `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, attempt)
       VALUES ($1, 'done.csv', 100, $2, $3, 'COMPLETED', $4, 1)`,
      [completedId, sha256Hex(Buffer.from(completedId)), `imports/${completedId}/source`, clientA],
    );
    await importPool.query(
      `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, attempt, failure_reason)
       VALUES ($1, 'aborted.csv', 0, $2, $3, 'FAILED', $4, 1, 'UPLOAD_ABORTED')`,
      [abortedId, sha256Hex(Buffer.from(abortedId)), `imports/${abortedId}/source`, clientA],
    );

    expect(
      (
        await request(server)
          .post(`/v1/imports/${completedId}/retry`)
          .set('Authorization', `Bearer ${tokenA}`)
      ).status,
    ).toBe(409);

    expect(
      (
        await request(server)
          .post(`/v1/imports/${abortedId}/retry`)
          .set('Authorization', `Bearer ${tokenA}`)
      ).status,
    ).toBe(409);
  });

  it('AC-18 & AC-19: EventsConsumer deduplicates via import.inbox, applies progressed/completed/failed (with counts), and ignores out-of-order seq', async () => {
    const bus = new AmqpMessageBusAdapter({ url: getRabbitMqUrl() });
    await bus.connect();
    await bus.assertTopology();

    try {
      // Job 1: progressed -> duplicate progressed -> completed -> late out-of-order progressed
      const job1 = randomUUID();
      createdJobIds.push(job1);
      await importPool.query(
        `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, attempt)
         VALUES ($1, 'events1.csv', 100, $2, $3, 'QUEUED', $4, 1)`,
        [job1, sha256Hex(Buffer.from(job1)), `imports/${job1}/source`, clientA],
      );

      const progMsgId = randomUUID();
      const compMsgId = randomUUID();
      const lateMsgId = randomUUID();
      createdInboxIds.push(progMsgId, compMsgId, lateMsgId);

      const progEnvelope = {
        messageId: progMsgId,
        type: ROUTING_KEYS.PROCESS_PROGRESSED,
        version: 1,
        correlationId: job1,
        causationId: progMsgId,
        seq: 10,
        occurredAt: new Date().toISOString(),
        payload: {
          jobId: job1,
          attempt: 1,
          lastSheetNo: 1,
          lastRowNo: 10,
          validRows: 8,
          invalidRows: 2,
        },
      };

      // Publish progressed twice (duplicate messageId)
      await bus.publish({
        exchange: EXCHANGES.EVENTS,
        routingKey: ROUTING_KEYS.PROCESS_PROGRESSED,
        payload: progEnvelope,
        messageId: progMsgId,
        correlationId: job1,
        type: ROUTING_KEYS.PROCESS_PROGRESSED,
      });
      await bus.publish({
        exchange: EXCHANGES.EVENTS,
        routingKey: ROUTING_KEYS.PROCESS_PROGRESSED,
        payload: { ...progEnvelope, payload: { ...progEnvelope.payload, validRows: 999 } },
        messageId: progMsgId,
        correlationId: job1,
        type: ROUTING_KEYS.PROCESS_PROGRESSED,
      });

      await waitFor(async () => {
        const r = await importPool.query<{
          status: string;
          valid_rows: string;
          last_event_seq: string;
        }>('SELECT status, valid_rows, last_event_seq FROM import.jobs WHERE id = $1', [job1]);
        return r.rows[0]?.status === 'PROCESSING' ? r.rows[0] : null;
      });

      // Publish completed (seq = 20)
      await bus.publish({
        exchange: EXCHANGES.EVENTS,
        routingKey: ROUTING_KEYS.PROCESS_COMPLETED,
        payload: {
          messageId: compMsgId,
          type: ROUTING_KEYS.PROCESS_COMPLETED,
          version: 1,
          correlationId: job1,
          causationId: compMsgId,
          seq: 20,
          occurredAt: new Date().toISOString(),
          payload: {
            jobId: job1,
            attempt: 1,
            validRows: 18,
            invalidRows: 2,
            status: 'COMPLETED_WITH_ERRORS',
          },
        },
        messageId: compMsgId,
        correlationId: job1,
        type: ROUTING_KEYS.PROCESS_COMPLETED,
      });

      await waitFor(async () => {
        const r = await importPool.query<{ status: string; last_event_seq: string }>(
          'SELECT status, last_event_seq FROM import.jobs WHERE id = $1',
          [job1],
        );
        return r.rows[0]?.status === 'COMPLETED_WITH_ERRORS' ? r.rows[0] : null;
      });

      // AC-19: Publish late out-of-order progressed (new messageId, seq = 15 < 20)
      await bus.publish({
        exchange: EXCHANGES.EVENTS,
        routingKey: ROUTING_KEYS.PROCESS_PROGRESSED,
        payload: {
          messageId: lateMsgId,
          type: ROUTING_KEYS.PROCESS_PROGRESSED,
          version: 1,
          correlationId: job1,
          causationId: lateMsgId,
          seq: 15,
          occurredAt: new Date().toISOString(),
          payload: {
            jobId: job1,
            attempt: 1,
            lastSheetNo: 1,
            lastRowNo: 15,
            validRows: 12,
            invalidRows: 3,
          },
        },
        messageId: lateMsgId,
        correlationId: job1,
        type: ROUTING_KEYS.PROCESS_PROGRESSED,
      });

      await waitFor(async () => {
        const r = await importPool.query(
          'SELECT message_id FROM import.inbox WHERE message_id = $1',
          [lateMsgId],
        );
        return r.rowCount === 1 ? true : null;
      });

      // Job 1 must still be COMPLETED_WITH_ERRORS with seq = 20 and validRows = 18
      const job1Final = await importPool.query<{
        status: string;
        valid_rows: string;
        invalid_rows: string;
        last_event_seq: string;
        completed_at: Date | null;
      }>(
        'SELECT status, valid_rows, invalid_rows, last_event_seq, completed_at FROM import.jobs WHERE id = $1',
        [job1],
      );
      expect(job1Final.rows[0]?.status).toBe('COMPLETED_WITH_ERRORS');
      expect(Number(job1Final.rows[0]?.valid_rows)).toBe(18);
      expect(Number(job1Final.rows[0]?.invalid_rows)).toBe(2);
      expect(Number(job1Final.rows[0]?.last_event_seq)).toBe(20);
      expect(job1Final.rows[0]?.completed_at).not.toBeNull();

      // Job 2: import.process.failed persists failure_reason AND valid_rows / invalid_rows
      const job2 = randomUUID();
      const failMsgId = randomUUID();
      createdJobIds.push(job2);
      createdInboxIds.push(failMsgId);
      await importPool.query(
        `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, uploaded_by, attempt)
         VALUES ($1, 'events2.csv', 100, $2, $3, 'PROCESSING', $4, 1)`,
        [job2, sha256Hex(Buffer.from(job2)), `imports/${job2}/source`, clientA],
      );

      await bus.publish({
        exchange: EXCHANGES.EVENTS,
        routingKey: ROUTING_KEYS.PROCESS_FAILED,
        payload: {
          messageId: failMsgId,
          type: ROUTING_KEYS.PROCESS_FAILED,
          version: 1,
          correlationId: job2,
          causationId: failMsgId,
          seq: 50,
          occurredAt: new Date().toISOString(),
          payload: {
            jobId: job2,
            attempt: 1,
            failureReason: 'DELIVERY_LIMIT_EXCEEDED',
            validRows: 7,
            invalidRows: 3,
          },
        },
        messageId: failMsgId,
        correlationId: job2,
        type: ROUTING_KEYS.PROCESS_FAILED,
      });

      const job2Final = await waitFor(async () => {
        const r = await importPool.query<{
          status: string;
          valid_rows: string;
          invalid_rows: string;
          failure_reason: string | null;
        }>(
          'SELECT status, valid_rows, invalid_rows, failure_reason FROM import.jobs WHERE id = $1',
          [job2],
        );
        return r.rows[0]?.status === 'FAILED' ? r.rows[0] : null;
      });

      expect(job2Final.failure_reason).toBe('DELIVERY_LIMIT_EXCEEDED');
      expect(Number(job2Final.valid_rows)).toBe(7);
      expect(Number(job2Final.invalid_rows)).toBe(3);
    } finally {
      await bus.close();
    }
  });
});
