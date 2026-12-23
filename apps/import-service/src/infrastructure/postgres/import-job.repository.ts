import {
  ROUTING_KEYS,
  commandMessageId,
  type DuplicateOfSummary,
  type ImportJobStatus,
  type ProcessRequestedEnvelope,
} from '@bankrec/contracts';
import type { Pool, PoolClient } from 'pg';
import type {
  ApplyProcessingEventResult,
  CreateUploadingJobInput,
  CreateUploadingJobResult,
  FinalizeUploadInput,
  FinalizeUploadResult,
  ImportJobRepositoryPort,
  LifecycleTransitionResult,
  PendingObjectCleanup,
  ProcessingEventEnvelope,
  StaleUploadingJob,
} from '../../application/ports/import-job.repository.port.js';
import {
  canCancelJob,
  canConfirmJob,
  canRetryJob,
  isCancelIdempotent,
  isConfirmIdempotent,
  isRetryIdempotent,
  type ImportJobRecord,
} from '../../domain/job-state.js';

const PLACEHOLDER_CHECKSUM = '0'.repeat(64);
const REAPER_ADVISORY_LOCK_KEY = 'bankrec:import:reaper';

interface DbImportJobRow {
  readonly id: string;
  readonly file_name: string;
  readonly file_size: string;
  readonly checksum: string;
  readonly storage_key: string;
  readonly status: ImportJobStatus;
  readonly duplicate_of: string | null;
  readonly uploaded_by: string;
  readonly idempotency_key: string | null;
  readonly attempt: number;
  readonly valid_rows: string;
  readonly invalid_rows: string;
  readonly last_event_seq: string;
  readonly failure_reason: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly completed_at: Date | null;
}

function mapJobRow(row: DbImportJobRow): ImportJobRecord {
  return {
    id: row.id,
    fileName: row.file_name,
    fileSize: Number(row.file_size),
    checksum: row.checksum.trim(),
    storageKey: row.storage_key,
    status: row.status,
    duplicateOf: row.duplicate_of,
    uploadedBy: row.uploaded_by,
    idempotencyKey: row.idempotency_key,
    attempt: row.attempt,
    validRows: Number(row.valid_rows),
    invalidRows: Number(row.invalid_rows),
    lastEventSeq: Number(row.last_event_seq),
    failureReason: row.failure_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === '23505'
  );
}

function buildProcessRequestedEnvelope(input: {
  readonly jobId: string;
  readonly fileName: string;
  readonly storageKey: string;
  readonly attempt: number;
}): ProcessRequestedEnvelope {
  const messageId = commandMessageId(input.jobId, ROUTING_KEYS.PROCESS_REQUESTED, input.attempt);
  return {
    messageId,
    type: ROUTING_KEYS.PROCESS_REQUESTED,
    version: 1,
    correlationId: input.jobId,
    causationId: messageId,
    seq: input.attempt,
    occurredAt: new Date().toISOString(),
    payload: {
      jobId: input.jobId,
      fileName: input.fileName,
      storageKey: input.storageKey,
      attempt: input.attempt,
    },
  };
}

async function enqueueProcessCommand(
  client: PoolClient,
  job: Pick<ImportJobRecord, 'id' | 'fileName' | 'storageKey' | 'attempt'>,
): Promise<void> {
  const envelope = buildProcessRequestedEnvelope({
    jobId: job.id,
    fileName: job.fileName,
    storageKey: job.storageKey,
    attempt: job.attempt,
  });

  await client.query(
    `INSERT INTO import.outbox (id, routing_key, payload)
     VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (id) DO NOTHING`,
    [envelope.messageId, ROUTING_KEYS.PROCESS_REQUESTED, JSON.stringify(envelope)],
  );
}

export class PostgresImportJobRepository implements ImportJobRepositoryPort {
  constructor(private readonly pool: Pool) {}

  async findById(jobId: string): Promise<ImportJobRecord | null> {
    const result = await this.pool.query<DbImportJobRow>(
      `SELECT *
         FROM import.jobs
        WHERE id = $1`,
      [jobId],
    );
    const row = result.rows[0];
    return row ? mapJobRow(row) : null;
  }

  async findByIdForOwner(jobId: string, uploadedBy: string): Promise<ImportJobRecord | null> {
    const result = await this.pool.query<DbImportJobRow>(
      `SELECT *
         FROM import.jobs
        WHERE id = $1
          AND uploaded_by = $2`,
      [jobId, uploadedBy],
    );
    const row = result.rows[0];
    return row ? mapJobRow(row) : null;
  }

  async findByIdempotencyKey(
    uploadedBy: string,
    idempotencyKey: string,
  ): Promise<ImportJobRecord | null> {
    const result = await this.pool.query<DbImportJobRow>(
      `SELECT *
         FROM import.jobs
        WHERE uploaded_by = $1
          AND idempotency_key = $2`,
      [uploadedBy, idempotencyKey],
    );
    const row = result.rows[0];
    return row ? mapJobRow(row) : null;
  }

  async findDuplicateSummary(jobId: string): Promise<DuplicateOfSummary | null> {
    const result = await this.pool.query<{
      id: string;
      file_name: string;
      valid_rows: string;
    }>(
      `SELECT id, file_name, valid_rows
         FROM import.jobs
        WHERE id = $1`,
      [jobId],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    return {
      jobId: row.id,
      fileName: row.file_name,
      validRows: Number(row.valid_rows),
    };
  }

  async createUploadingJob(input: CreateUploadingJobInput): Promise<CreateUploadingJobResult> {
    try {
      const result = await this.pool.query<DbImportJobRow>(
        `INSERT INTO import.jobs (
           id, file_name, file_size, checksum, storage_key, status,
           uploaded_by, idempotency_key, attempt
         )
         VALUES ($1, $2, 0, $3, $4, 'UPLOADING', $5, $6, 1)
         RETURNING *`,
        [
          input.id,
          input.fileName,
          PLACEHOLDER_CHECKSUM,
          input.storageKey,
          input.uploadedBy,
          input.idempotencyKey,
        ],
      );
      const row = result.rows[0];
      if (!row) {
        throw new Error('Failed to create UPLOADING import job');
      }
      return { created: true, job: mapJobRow(row) };
    } catch (err: unknown) {
      if (input.idempotencyKey && isPgUniqueViolation(err)) {
        const existing = await this.findByIdempotencyKey(input.uploadedBy, input.idempotencyKey);
        if (existing) {
          return { created: false, existing };
        }
      }
      throw err;
    }
  }

  async deleteUploadingJob(jobId: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM import.jobs
        WHERE id = $1
          AND status = 'UPLOADING'`,
      [jobId],
    );
  }

  async finalizeUpload(input: FinalizeUploadInput): Promise<FinalizeUploadResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Serialize concurrent finalizations for the same file checksum (§5).
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [input.checksum]);

      const earlierRes = await client.query<{
        id: string;
        file_name: string;
        valid_rows: string;
      }>(
        `SELECT id, file_name, valid_rows
           FROM import.jobs
          WHERE checksum = $1
            AND id <> $2
            AND (
              status IN ('QUEUED', 'PROCESSING', 'COMPLETED', 'COMPLETED_WITH_ERRORS')
              OR (status = 'FAILED' AND (valid_rows > 0 OR invalid_rows > 0))
            )
          ORDER BY created_at DESC
          LIMIT 1`,
        [input.checksum, input.jobId],
      );

      const earlier = earlierRes.rows[0];

      if (earlier) {
        const updated = await client.query<DbImportJobRow>(
          `UPDATE import.jobs
              SET file_name = $2,
                  file_size = $3,
                  checksum = $4,
                  status = 'AWAITING_CONFIRMATION',
                  duplicate_of = $5,
                  updated_at = now()
            WHERE id = $1
              AND status = 'UPLOADING'
            RETURNING *`,
          [input.jobId, input.fileName, input.fileSize, input.checksum, earlier.id],
        );
        const row = updated.rows[0];
        if (!row) {
          throw new Error(`CAS transition failed while finalizing duplicate job ${input.jobId}`);
        }
        await client.query('COMMIT');
        return {
          kind: 'duplicate',
          job: mapJobRow(row),
          duplicateOf: {
            jobId: earlier.id,
            fileName: earlier.file_name,
            validRows: Number(earlier.valid_rows),
          },
        };
      }

      const updated = await client.query<DbImportJobRow>(
        `UPDATE import.jobs
            SET file_name = $2,
                file_size = $3,
                checksum = $4,
                status = 'QUEUED',
                updated_at = now()
          WHERE id = $1
            AND status = 'UPLOADING'
          RETURNING *`,
        [input.jobId, input.fileName, input.fileSize, input.checksum],
      );
      const row = updated.rows[0];
      if (!row) {
        throw new Error(`CAS transition failed while queuing job ${input.jobId}`);
      }

      const job = mapJobRow(row);
      await enqueueProcessCommand(client, job);

      await client.query('COMMIT');
      return { kind: 'queued', job };
    } catch (err: unknown) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async confirmJob(jobId: string, uploadedBy: string): Promise<LifecycleTransitionResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const cas = await client.query<DbImportJobRow>(
        `UPDATE import.jobs
            SET status = 'QUEUED',
                updated_at = now()
          WHERE id = $1
            AND uploaded_by = $2
            AND status = 'AWAITING_CONFIRMATION'
          RETURNING *`,
        [jobId, uploadedBy],
      );

      const updatedRow = cas.rows[0];
      if (updatedRow) {
        const job = mapJobRow(updatedRow);
        await enqueueProcessCommand(client, job);
        await client.query('COMMIT');
        return { outcome: 'transitioned', job };
      }

      const existingRes = await client.query<DbImportJobRow>(
        `SELECT *
           FROM import.jobs
          WHERE id = $1
            AND uploaded_by = $2`,
        [jobId, uploadedBy],
      );
      await client.query('COMMIT');

      const existingRow = existingRes.rows[0];
      if (!existingRow) {
        return { outcome: 'not_found' };
      }
      const existing = mapJobRow(existingRow);
      if (isConfirmIdempotent(existing.status)) {
        return { outcome: 'idempotent', job: existing };
      }
      return {
        outcome: 'invalid_state',
        job: existing,
        reason: `Cannot confirm job in status ${existing.status}`,
      };
    } catch (err: unknown) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async cancelJob(jobId: string, uploadedBy: string): Promise<LifecycleTransitionResult> {
    const cas = await this.pool.query<DbImportJobRow>(
      `UPDATE import.jobs
          SET status = 'CANCELLED',
              completed_at = now(),
              updated_at = now()
        WHERE id = $1
          AND uploaded_by = $2
          AND status = 'AWAITING_CONFIRMATION'
        RETURNING *`,
      [jobId, uploadedBy],
    );

    const updatedRow = cas.rows[0];
    if (updatedRow) {
      return { outcome: 'transitioned', job: mapJobRow(updatedRow) };
    }

    const existing = await this.findByIdForOwner(jobId, uploadedBy);
    if (!existing) {
      return { outcome: 'not_found' };
    }
    if (isCancelIdempotent(existing.status)) {
      return { outcome: 'idempotent', job: existing };
    }
    return {
      outcome: 'invalid_state',
      job: existing,
      reason: `Cannot cancel job in status ${existing.status}`,
    };
  }

  async retryJob(jobId: string, uploadedBy: string): Promise<LifecycleTransitionResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const cas = await client.query<DbImportJobRow>(
        `UPDATE import.jobs
            SET status = 'QUEUED',
                attempt = attempt + 1,
                failure_reason = NULL,
                completed_at = NULL,
                updated_at = now()
          WHERE id = $1
            AND uploaded_by = $2
            AND status = 'FAILED'
            AND (failure_reason IS NULL OR failure_reason <> 'UPLOAD_ABORTED')
          RETURNING *`,
        [jobId, uploadedBy],
      );

      const updatedRow = cas.rows[0];
      if (updatedRow) {
        const job = mapJobRow(updatedRow);
        await enqueueProcessCommand(client, job);
        await client.query('COMMIT');
        return { outcome: 'transitioned', job };
      }

      const existingRes = await client.query<DbImportJobRow>(
        `SELECT *
           FROM import.jobs
          WHERE id = $1
            AND uploaded_by = $2`,
        [jobId, uploadedBy],
      );
      await client.query('COMMIT');

      const existingRow = existingRes.rows[0];
      if (!existingRow) {
        return { outcome: 'not_found' };
      }
      const existing = mapJobRow(existingRow);
      if (isRetryIdempotent(existing)) {
        return { outcome: 'idempotent', job: existing };
      }
      const reason =
        existing.status === 'FAILED' && existing.failureReason === 'UPLOAD_ABORTED'
          ? 'Cannot retry a job whose upload was aborted'
          : `Cannot retry job in status ${existing.status}`;
      return { outcome: 'invalid_state', job: existing, reason };
    } catch (err: unknown) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async applyProcessingEvent(
    envelope: ProcessingEventEnvelope,
  ): Promise<ApplyProcessingEventResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const inboxRes = await client.query<{ message_id: string }>(
        `INSERT INTO import.inbox (message_id)
         VALUES ($1)
         ON CONFLICT (message_id) DO NOTHING
         RETURNING message_id`,
        [envelope.messageId],
      );

      if (inboxRes.rowCount === 0) {
        await client.query('COMMIT');
        return { duplicateMessage: true, applied: false };
      }

      let rowCount = 0;

      if (envelope.type === ROUTING_KEYS.PROCESS_PROGRESSED) {
        const res = await client.query(
          `UPDATE import.jobs
              SET status = 'PROCESSING',
                  valid_rows = $3,
                  invalid_rows = $4,
                  last_event_seq = $2,
                  updated_at = now()
            WHERE id = $1
              AND attempt = $5
              AND last_event_seq < $2
              AND status IN ('QUEUED', 'PROCESSING')`,
          [
            envelope.payload.jobId,
            envelope.seq,
            envelope.payload.validRows,
            envelope.payload.invalidRows,
            envelope.payload.attempt,
          ],
        );
        rowCount = res.rowCount ?? 0;
      } else if (envelope.type === ROUTING_KEYS.PROCESS_COMPLETED) {
        const res = await client.query(
          `UPDATE import.jobs
              SET status = $3,
                  valid_rows = $4,
                  invalid_rows = $5,
                  last_event_seq = $2,
                  failure_reason = NULL,
                  completed_at = now(),
                  updated_at = now()
            WHERE id = $1
              AND attempt = $6
              AND last_event_seq < $2
              AND status IN ('QUEUED', 'PROCESSING')`,
          [
            envelope.payload.jobId,
            envelope.seq,
            envelope.payload.status,
            envelope.payload.validRows,
            envelope.payload.invalidRows,
            envelope.payload.attempt,
          ],
        );
        rowCount = res.rowCount ?? 0;
      } else {
        const res = await client.query(
          `UPDATE import.jobs
              SET status = 'FAILED',
                  valid_rows = $3,
                  invalid_rows = $4,
                  failure_reason = $5,
                  last_event_seq = $2,
                  completed_at = now(),
                  updated_at = now()
            WHERE id = $1
              AND attempt = $6
              AND last_event_seq < $2
              AND status IN ('QUEUED', 'PROCESSING')`,
          [
            envelope.payload.jobId,
            envelope.seq,
            envelope.payload.validRows,
            envelope.payload.invalidRows,
            envelope.payload.failureReason,
            envelope.payload.attempt,
          ],
        );
        rowCount = res.rowCount ?? 0;
      }

      await client.query('COMMIT');
      return { duplicateMessage: false, applied: rowCount > 0 };
    } catch (err: unknown) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async reapStaleUploadingJobs(
    olderThanMs: number,
    limit: number,
  ): Promise<readonly StaleUploadingJob[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query<{ id: string; storage_key: string }>(
        `WITH stale AS (
           SELECT id
             FROM import.jobs
            WHERE status = 'UPLOADING'
              AND updated_at < now() - ($1::bigint * interval '1 millisecond')
            ORDER BY updated_at ASC
            LIMIT $2
            FOR UPDATE SKIP LOCKED
         ),
         reaped AS (
           UPDATE import.jobs AS j
              SET status = 'FAILED',
                  failure_reason = 'UPLOAD_ABORTED',
                  idempotency_key = NULL,
                  completed_at = now(),
                  updated_at = now()
             FROM stale
            WHERE j.id = stale.id
              AND j.status = 'UPLOADING'
            RETURNING j.id, j.storage_key
         ),
         enqueued AS (
           INSERT INTO import.object_cleanups (storage_key, job_id)
           SELECT storage_key, id FROM reaped
           ON CONFLICT (storage_key) DO NOTHING
         )
         SELECT id, storage_key FROM reaped`,
        [olderThanMs, limit],
      );
      await client.query('COMMIT');
      return res.rows.map((r) => ({ id: r.id, storageKey: r.storage_key }));
    } catch (err: unknown) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async enqueueObjectCleanup(input: {
    readonly storageKey: string;
    readonly jobId: string;
    readonly lastError?: string;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO import.object_cleanups (storage_key, job_id, last_error)
       VALUES ($1, $2, $3)
       ON CONFLICT (storage_key) DO UPDATE
         SET last_error = COALESCE(EXCLUDED.last_error, import.object_cleanups.last_error),
             next_retry_at = LEAST(import.object_cleanups.next_retry_at, now())`,
      [input.storageKey, input.jobId, input.lastError ?? null],
    );
  }

  async claimPendingObjectCleanups(limit: number): Promise<readonly PendingObjectCleanup[]> {
    // Exclude any storage_key still referenced by an active, committed, or retryable job (P7-17, R-11).
    const res = await this.pool.query<{
      storage_key: string;
      job_id: string;
      attempts: number;
    }>(
      `SELECT c.storage_key, c.job_id, c.attempts
         FROM import.object_cleanups c
        WHERE c.next_retry_at <= now()
          AND NOT EXISTS (
            SELECT 1
              FROM import.jobs j
             WHERE j.storage_key = c.storage_key
               AND (
                 j.status IN ('UPLOADING', 'QUEUED', 'PROCESSING', 'AWAITING_CONFIRMATION', 'COMPLETED', 'COMPLETED_WITH_ERRORS')
                 OR (j.status = 'FAILED' AND j.failure_reason IS DISTINCT FROM 'UPLOAD_ABORTED')
               )
          )
        ORDER BY c.next_retry_at ASC, c.created_at ASC
        LIMIT $1`,
      [limit],
    );
    return res.rows.map((row) => ({
      storageKey: row.storage_key,
      jobId: row.job_id,
      attempts: row.attempts,
    }));
  }

  async completeObjectCleanup(storageKey: string): Promise<void> {
    await this.pool.query('DELETE FROM import.object_cleanups WHERE storage_key = $1', [
      storageKey,
    ]);
  }

  async rescheduleObjectCleanup(input: {
    readonly storageKey: string;
    readonly errorName: string;
    readonly backoffMs: number;
  }): Promise<void> {
    await this.pool.query(
      `UPDATE import.object_cleanups
          SET attempts = attempts + 1,
              last_error = $2,
              next_retry_at = now() + ($3::bigint * interval '1 millisecond')
        WHERE storage_key = $1`,
      [input.storageKey, input.errorName, input.backoffMs],
    );
  }

  async expireIdempotencyKeys(olderThanMs: number): Promise<number> {
    const res = await this.pool.query(
      `UPDATE import.jobs
          SET idempotency_key = NULL,
              updated_at = now()
        WHERE idempotency_key IS NOT NULL
          AND status <> 'UPLOADING'
          AND created_at < now() - ($1::bigint * interval '1 millisecond')`,
      [olderThanMs],
    );
    return res.rowCount ?? 0;
  }

  async withReaperLock<T>(
    work: () => Promise<T>,
  ): Promise<{ readonly acquired: boolean; readonly result?: T }> {
    const client = await this.pool.connect();
    let acquired = false;
    try {
      const lockRes = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(hashtext($1)) AS locked',
        [REAPER_ADVISORY_LOCK_KEY],
      );
      acquired = lockRes.rows[0]?.locked === true;
      if (!acquired) {
        return { acquired: false };
      }
      const result = await work();
      return { acquired: true, result };
    } finally {
      if (acquired) {
        await client
          .query('SELECT pg_advisory_unlock(hashtext($1))', [REAPER_ADVISORY_LOCK_KEY])
          .catch(() => undefined);
      }
      client.release();
    }
  }
}

export { canCancelJob, canConfirmJob, canRetryJob };
