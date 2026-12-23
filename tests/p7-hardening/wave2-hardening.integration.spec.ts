import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { ENVELOPE_VERSION, ROUTING_KEYS, commandMessageId } from '@bankrec/contracts';
import type { Request } from 'express';
import { Pool } from 'pg';
import type { ImportJobRepositoryPort } from '../../apps/import-service/src/application/ports/import-job.repository.port.js';
import type { ObjectStoragePort } from '../../apps/import-service/src/application/ports/object-storage.port.js';
import { UploadImportUseCase } from '../../apps/import-service/src/application/upload-import.use-case.js';
import { PostgresImportJobRepository } from '../../apps/import-service/src/infrastructure/postgres/import-job.repository.js';
import { PostgresPerClientRateLimiter } from '../../apps/import-service/src/interface/http/rate-limiter.js';
import { ImportReaperJob } from '../../apps/import-service/src/interface/jobs/reaper.js';
import { PostgresProcessingJobRepository } from '../../apps/processing-service/src/infrastructure/postgres/processing-job.repository.js';
import { runMigrations } from '../../scripts/migrate.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function loadEnv(): void {
  const envPath = path.join(REPO_ROOT, '.env');
  if (existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
}

describe('Phase 7 Wave 2 Integration — Attempt Fencing (P7-04), Shared Quota (P7-15), Confirm FAILED (P7-16) & Durable Cleanup (P7-17)', () => {
  let importPool: Pool;
  let ledgerPool: Pool;

  beforeAll(async () => {
    loadEnv();
    const host = process.env['POSTGRES_HOST'] ?? '127.0.0.1';
    const port = Number(process.env['POSTGRES_PORT'] ?? '5432');
    const database = process.env['POSTGRES_DB'] ?? 'bankrec';

    await runMigrations(
      {
        POSTGRES_HOST: host,
        POSTGRES_PORT: port,
        POSTGRES_DB: database,
        POSTGRES_USER: process.env['POSTGRES_USER'] ?? 'postgres',
        POSTGRES_PASSWORD: process.env['POSTGRES_PASSWORD'] ?? 'local_dev_postgres_password',
        IDENTITY_DB_USER: process.env['IDENTITY_DB_USER'] ?? 'identity_svc',
        IDENTITY_DB_PASSWORD: process.env['IDENTITY_DB_PASSWORD'] ?? 'local_dev_identity_password',
        IMPORT_DB_USER: process.env['IMPORT_DB_USER'] ?? 'import_svc',
        IMPORT_DB_PASSWORD: process.env['IMPORT_DB_PASSWORD'] ?? 'local_dev_import_password',
        LEDGER_DB_USER: process.env['LEDGER_DB_USER'] ?? 'ledger_svc',
        LEDGER_DB_PASSWORD: process.env['LEDGER_DB_PASSWORD'] ?? 'local_dev_ledger_password',
      },
      REPO_ROOT,
    );

    importPool = new Pool({
      host,
      port,
      database,
      user: process.env['IMPORT_DB_USER'] ?? 'import_svc',
      password: process.env['IMPORT_DB_PASSWORD'] ?? 'local_dev_import_password',
    });

    ledgerPool = new Pool({
      host,
      port,
      database,
      user: process.env['LEDGER_DB_USER'] ?? 'ledger_svc',
      password: process.env['LEDGER_DB_PASSWORD'] ?? 'local_dev_ledger_password',
    });
  }, 30_000);

  afterAll(async () => {
    await importPool?.end();
    await ledgerPool?.end();
  });

  it('AC-4 (P7-04): fences stale attempt-1 commands, DLQ messages, and processing events once attempt-2 is active', async () => {
    const ledgerRepo = new PostgresProcessingJobRepository(ledgerPool);
    const importRepo = new PostgresImportJobRepository(importPool);
    const jobId = randomUUID();
    const checksum = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');

    // Seed Processing ledger job at attempt 1 -> FAILED -> retried to attempt 2 (QUEUED).
    await ledgerRepo.upsertJob({
      jobId,
      fileName: 'attempt-fence.csv',
      attempt: 1,
      commandMessageId: commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 1),
    });
    const lease1 = await ledgerRepo.acquireLease({
      jobId,
      workerId: 'w1',
      leaseDurationMs: 60_000,
      attempt: 1,
    });
    expect(lease1).not.toBeNull();
    await ledgerRepo.failJob({
      jobId,
      workerId: 'w1',
      attempt: 1,
      failureReason: 'TEMP_FAIL',
      envelope: {
        messageId: commandMessageId(jobId, 'failed:1', 1),
        type: ROUTING_KEYS.PROCESS_FAILED,
        version: ENVELOPE_VERSION,
        correlationId: jobId,
        causationId: commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 1),
        seq: 100,
        occurredAt: new Date().toISOString(),
        payload: {
          jobId,
          attempt: 1,
          failureReason: 'TEMP_FAIL',
          validRows: 0,
          invalidRows: 0,
        },
      },
    });

    // Advance to attempt 2
    const upserted2 = await ledgerRepo.upsertJob({
      jobId,
      fileName: 'attempt-fence.csv',
      attempt: 2,
      commandMessageId: commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 2),
    });
    expect(upserted2.attempt).toBe(2);
    expect(upserted2.status).toBe('QUEUED');

    // Stale attempt 1 command CANNOT acquire lease for attempt 2.
    const staleLease = await ledgerRepo.acquireLease({
      jobId,
      workerId: 'stale-w1',
      leaseDurationMs: 60_000,
      attempt: 1,
    });
    expect(staleLease).toBeNull();

    // Current attempt 2 acquires lease cleanly.
    const lease2 = await ledgerRepo.acquireLease({
      jobId,
      workerId: 'w2',
      leaseDurationMs: 60_000,
      attempt: 2,
    });
    expect(lease2?.attempt).toBe(2);

    // Delayed attempt 1 DLQ message MUST NOT fail attempt 2.
    const dlqUpdated = await ledgerRepo.markFailedFromDlq({
      jobId,
      fileName: 'attempt-fence.csv',
      attempt: 1,
      commandMessageId: commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 1),
      failureReason: 'DELIVERY_LIMIT_EXCEEDED',
      buildEnvelope: ({ validRows, invalidRows }) => ({
        messageId: commandMessageId(jobId, 'dlq-stale:1', 1),
        type: ROUTING_KEYS.PROCESS_FAILED,
        version: ENVELOPE_VERSION,
        correlationId: jobId,
        causationId: commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 1),
        seq: 999_999,
        occurredAt: new Date().toISOString(),
        payload: {
          jobId,
          attempt: 1,
          failureReason: 'DELIVERY_LIMIT_EXCEEDED',
          validRows,
          invalidRows,
        },
      }),
    });
    expect(dlqUpdated).toBe(false);

    // Import side: create job, finalize QUEUED, fail attempt 1, retry to attempt 2, send stale attempt-1 failed event.
    await importRepo.createUploadingJob({
      id: jobId,
      fileName: 'attempt-fence.csv',
      storageKey: `imports/${jobId}/source`,
      uploadedBy: 'p7-fence-client',
      idempotencyKey: null,
    });
    await importRepo.finalizeUpload({
      jobId,
      fileName: 'attempt-fence.csv',
      fileSize: 128,
      checksum,
      storageKey: `imports/${jobId}/source`,
    });
    await importRepo.applyProcessingEvent({
      messageId: commandMessageId(jobId, 'imp-fail:1', 1),
      type: ROUTING_KEYS.PROCESS_FAILED,
      version: ENVELOPE_VERSION,
      correlationId: jobId,
      causationId: jobId,
      seq: 10,
      occurredAt: new Date().toISOString(),
      payload: {
        jobId,
        attempt: 1,
        failureReason: 'DELIVERY_LIMIT_EXCEEDED',
        validRows: 0,
        invalidRows: 0,
      },
    });
    // Also check AC-16: confirm on FAILED job returns idempotent current state (200).
    const confirmFailed = await importRepo.confirmJob(jobId, 'p7-fence-client');
    expect(confirmFailed.outcome).toBe('idempotent');
    if (confirmFailed.outcome === 'idempotent') {
      expect(confirmFailed.job.status).toBe('FAILED');
    }

    const retried = await importRepo.retryJob(jobId, 'p7-fence-client');
    expect(retried.outcome).toBe('transitioned');
    if (retried.outcome === 'transitioned') {
      expect(retried.job.attempt).toBe(2);
    }

    // Stale attempt-1 event with a HIGHER seq MUST be ignored because attempt != 2.
    const staleEventRes = await importRepo.applyProcessingEvent({
      messageId: commandMessageId(jobId, 'stale-evt:1', 1),
      type: ROUTING_KEYS.PROCESS_FAILED,
      version: ENVELOPE_VERSION,
      correlationId: jobId,
      causationId: jobId,
      seq: 500,
      occurredAt: new Date().toISOString(),
      payload: {
        jobId,
        attempt: 1,
        failureReason: 'STALE_FAILURE',
        validRows: 0,
        invalidRows: 0,
      },
    });
    expect(staleEventRes).toEqual({ duplicateMessage: false, applied: false });

    // Attempt-2 completion applies cleanly.
    const validEventRes = await importRepo.applyProcessingEvent({
      messageId: commandMessageId(jobId, 'ok-evt:2', 2),
      type: ROUTING_KEYS.PROCESS_COMPLETED,
      version: ENVELOPE_VERSION,
      correlationId: jobId,
      causationId: jobId,
      seq: 200,
      occurredAt: new Date().toISOString(),
      payload: {
        jobId,
        attempt: 2,
        status: 'COMPLETED',
        validRows: 5,
        invalidRows: 0,
      },
    });
    expect(validEventRes).toEqual({ duplicateMessage: false, applied: true });
    const finalJob = await importRepo.findByIdForOwner(jobId, 'p7-fence-client');
    expect(finalJob?.status).toBe('COMPLETED');
    expect(finalJob?.validRows).toBe(5);
  });

  it('AC-15 (P7-15): two import replicas share PostgresPerClientRateLimiter quota and return Retry-After on excess', async () => {
    const fixedNow = Math.floor(Date.now() / 60_000) * 60_000 + 10_000;
    const replicaA = new PostgresPerClientRateLimiter(importPool, {
      maxRequests: 3,
      windowMs: 60_000,
      now: () => fixedNow,
    });
    const replicaB = new PostgresPerClientRateLimiter(importPool, {
      maxRequests: 3,
      windowMs: 60_000,
      now: () => fixedNow,
    });
    const clientId = `p7-shared-quota-${randomUUID()}`;

    expect((await replicaA.consume(clientId)).allowed).toBe(true);
    expect((await replicaB.consume(clientId)).allowed).toBe(true);
    expect((await replicaA.consume(clientId)).allowed).toBe(true);

    const fourth = await replicaB.consume(clientId);
    expect(fourth.allowed).toBe(false);
    expect(fourth.remaining).toBe(0);
    expect(fourth.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  });

  it('AC-17 (P7-17): retries failed S3 cleanup durably across sweeps/restarts and preserves committed source on ambiguous finalization', async () => {
    const repo = new PostgresImportJobRepository(importPool);
    const staleJobId = randomUUID();
    const staleKey = `imports/${staleJobId}/source`;

    await repo.createUploadingJob({
      id: staleJobId,
      fileName: 'abandoned.csv',
      storageKey: staleKey,
      uploadedBy: 'p7-reaper-client',
      idempotencyKey: `idem-${staleJobId}`,
    });
    // Backdate updated_at so reaper treats it as stale.
    await importPool.query(
      `UPDATE import.jobs SET updated_at = now() - interval '2 hours' WHERE id = $1`,
      [staleJobId],
    );

    let failNextDelete = true;
    const deletedKeys: string[] = [];
    const mockStorage: ObjectStoragePort = {
      ensureBucket: async () => undefined,
      startStreamUpload: () => ({
        done: Promise.resolve(),
        abort: async () => undefined,
      }),
      deleteObject: async (key: string) => {
        if (key === staleKey && failNextDelete) {
          failNextDelete = false;
          throw new Error('TransientS3Unavailable');
        }
        deletedKeys.push(key);
      },
      destroy: () => undefined,
    };

    // Sweep 1: marks FAILED(UPLOAD_ABORTED), enqueues cleanup intent, S3 delete throws -> rescheduled.
    const reaper1 = new ImportReaperJob(repo, mockStorage, {
      uploadTimeoutMs: 60_000,
      idempotencyTtlMs: 86_400_000,
      intervalMs: 60_000,
      cleanupRetryBaseMs: 1,
    });
    const sweep1 = await reaper1.runOnce();
    expect(sweep1.reapedUploadingCount).toBeGreaterThanOrEqual(1);
    expect(deletedKeys).not.toContain(staleKey);

    const pendingAfterFail = await importPool.query<{ attempts: number; last_error: string }>(
      'SELECT attempts, last_error FROM import.object_cleanups WHERE storage_key = $1',
      [staleKey],
    );
    expect(pendingAfterFail.rows[0]?.attempts).toBe(1);
    expect(pendingAfterFail.rows[0]?.last_error).toBe('Error');

    // Wait 15 ms so next_retry_at is due, then simulate a process restart with a fresh reaper instance.
    await new Promise((r) => setTimeout(r, 15));
    const reaper2 = new ImportReaperJob(repo, mockStorage, {
      uploadTimeoutMs: 60_000,
      idempotencyTtlMs: 86_400_000,
      intervalMs: 60_000,
      cleanupRetryBaseMs: 1,
    });
    const sweep2 = await reaper2.runOnce();
    expect(sweep2.deletedObjectsCount).toBeGreaterThanOrEqual(1);
    expect(deletedKeys).toContain(staleKey);

    const pendingAfterSuccess = await importPool.query(
      'SELECT 1 FROM import.object_cleanups WHERE storage_key = $1',
      [staleKey],
    );
    expect(pendingAfterSuccess.rowCount).toBe(0);

    // Ambiguous finalization tests (R-1, R-2): exercise real UploadImportUseCase.execute()
    // when finalizeUpload commits QUEUED in Postgres and then throws a simulated disconnect error.
    const buildMultipartRequest = (fileName: string, csvText: string): Request => {
      const boundary = `----BankRecTest${randomUUID().replace(/-/g, '')}`;
      const body = [
        `--${boundary}`,
        `Content-Disposition: form-data; name="file"; filename="${fileName}"`,
        'Content-Type: text/csv',
        '',
        csvText,
        `--${boundary}--`,
        '',
      ].join('\r\n');
      const stream = Readable.from([Buffer.from(body, 'utf8')]) as Readable & {
        headers: Record<string, string>;
      };
      stream.headers = {
        'content-type': `multipart/form-data; boundary=${boundary}`,
      };
      return stream as unknown as Request;
    };

    const noopLogger = {
      log: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    } as never;

    const runAmbiguousFinalizationScenario = async (failFindById: boolean): Promise<string> => {
      const deletedForScenario: string[] = [];
      let capturedJobId = '';

      const scenarioStorage: ObjectStoragePort = {
        ensureBucket: async () => undefined,
        startStreamUpload: (_key, body) => ({
          done: new Promise<void>((resolve, reject) => {
            body.on('data', () => undefined);
            body.on('end', () => resolve());
            body.on('error', reject);
          }),
          abort: async () => undefined,
        }),
        deleteObject: async (key: string) => {
          deletedForScenario.push(key);
        },
        destroy: () => undefined,
      };

      const wrappedRepo: ImportJobRepositoryPort = {
        createUploadingJob: async (input) => {
          capturedJobId = input.id;
          return repo.createUploadingJob(input);
        },
        deleteUploadingJob: (id) => repo.deleteUploadingJob(id),
        finalizeUpload: async (input) => {
          // Commit QUEUED + outbox command in Postgres, then simulate network drop before reply arrives.
          await repo.finalizeUpload(input);
          throw new Error('SimulatedPgConnectionResetAfterCommit');
        },
        findById: async (id) => {
          if (failFindById) {
            throw new Error('TransientPgUnavailableDuringReconcile');
          }
          return repo.findById(id);
        },
        findByIdForOwner: (id, owner) => repo.findByIdForOwner(id, owner),
        findByIdempotencyKey: (owner, key) => repo.findByIdempotencyKey(owner, key),
        findDuplicateSummary: (id) => repo.findDuplicateSummary(id),
        confirmJob: (id, owner) => repo.confirmJob(id, owner),
        cancelJob: (id, owner) => repo.cancelJob(id, owner),
        retryJob: (id, owner) => repo.retryJob(id, owner),
        applyProcessingEvent: (env) => repo.applyProcessingEvent(env),
        reapStaleUploadingJobs: (ms, limit) => repo.reapStaleUploadingJobs(ms, limit),
        expireIdempotencyKeys: (ms) => repo.expireIdempotencyKeys(ms),
        enqueueObjectCleanup: (input) => repo.enqueueObjectCleanup(input),
        claimPendingObjectCleanups: (limit) => repo.claimPendingObjectCleanups(limit),
        completeObjectCleanup: (key) => repo.completeObjectCleanup(key),
        rescheduleObjectCleanup: (input) => repo.rescheduleObjectCleanup(input),
        withReaperLock: (work) => repo.withReaperLock(work),
      };

      const useCase = new UploadImportUseCase(
        wrappedRepo,
        scenarioStorage,
        { maxFileSize: 10 * 1024 * 1024 },
        noopLogger,
      );

      const csv = `date,content,amount,type\n23/12/2026 10:00:00,RECONCILE-${randomUUID()},+100.000,Deposit\n`;
      await expect(
        useCase.execute({
          request: buildMultipartRequest('ambiguous.csv', csv),
          uploadedBy: 'p7-reconcile-client',
          idempotencyKey: null,
        }),
      ).rejects.toThrow('SimulatedPgConnectionResetAfterCommit');

      // MUST NOT delete the committed S3 object or delete the committed DB job.
      expect(deletedForScenario).toHaveLength(0);
      const persisted = await repo.findById(capturedJobId);
      expect(persisted?.status).toBe('QUEUED');
      return capturedJobId;
    };

    // Case A: findById succeeds -> sees QUEUED -> preserves S3 object.
    const committedJobId = await runAmbiguousFinalizationScenario(false);
    // Case B (R-1): findById throws transient DB error -> state unknown -> STILL preserves S3 object!
    await runAmbiguousFinalizationScenario(true);

    const committedKey = `imports/${committedJobId}/source`;
    // Defense-in-depth (R-11): claimPendingObjectCleanups MUST exclude QUEUED, UPLOADING, and retryable FAILED jobs.
    const liveUploadingId = randomUUID();
    const liveUploadingKey = `imports/${liveUploadingId}/source`;
    await repo.createUploadingJob({
      id: liveUploadingId,
      fileName: 'still-uploading.csv',
      storageKey: liveUploadingKey,
      uploadedBy: 'p7-reconcile-client',
      idempotencyKey: null,
    });

    const retryableFailedId = randomUUID();
    const retryableFailedKey = `imports/${retryableFailedId}/source`;
    await importPool.query(
      `INSERT INTO import.jobs (id, file_name, file_size, checksum, storage_key, status, failure_reason, uploaded_by)
       VALUES ($1, 'retryable.csv', 64, $2, $3, 'FAILED', 'DELIVERY_LIMIT_EXCEEDED', 'p7-reconcile-client')`,
      [
        retryableFailedId,
        randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, ''),
        retryableFailedKey,
      ],
    );

    await repo.enqueueObjectCleanup({ storageKey: committedKey, jobId: committedJobId });
    await repo.enqueueObjectCleanup({ storageKey: liveUploadingKey, jobId: liveUploadingId });
    await repo.enqueueObjectCleanup({ storageKey: retryableFailedKey, jobId: retryableFailedId });

    const claimed = await repo.claimPendingObjectCleanups(100);
    expect(claimed.some((c) => c.storageKey === committedKey)).toBe(false);
    expect(claimed.some((c) => c.storageKey === liveUploadingKey)).toBe(false);
    expect(claimed.some((c) => c.storageKey === retryableFailedKey)).toBe(false);

    // Clean up stray test intent rows.
    await repo.completeObjectCleanup(committedKey);
    await repo.completeObjectCleanup(liveUploadingKey);
    await repo.completeObjectCleanup(retryableFailedKey);
  });
});
