import {
  ROUTING_KEYS,
  type ProcessCompletedEnvelope,
  type ProcessFailedEnvelope,
  type ProcessProgressedEnvelope,
  type ProcessRequestedEnvelope,
  type RoutingKey,
} from '@bankrec/contracts';
import { type Pool, type PoolClient } from 'pg';
import { buildResumeCommand } from '../../application/resume-command.js';
import type {
  AcquireLeaseInput,
  CompleteJobInput,
  FailJobInput,
  MarkFailedFromDlqInput,
  ProcessingJobRecord,
  ProcessingJobRepositoryPort,
  ProcessingJobStatus,
  ReleaseAndResumeInput,
  UpsertProcessingJobInput,
} from '../../application/ports/processing-job.repository.port.js';

interface ProcessingJobRow {
  readonly job_id: string;
  readonly file_name: string;
  readonly status: ProcessingJobStatus;
  readonly attempt: number;
  readonly command_message_id: string;
  readonly locked_by: string | null;
  readonly lease_until: Date | null;
  readonly last_sheet_no: number;
  readonly last_row_no: string;
  readonly valid_rows: string;
  readonly invalid_rows: string;
  readonly failure_reason: string | null;
}

function mapRow(row: ProcessingJobRow): ProcessingJobRecord {
  return {
    jobId: row.job_id,
    fileName: row.file_name,
    status: row.status,
    attempt: row.attempt,
    commandMessageId: row.command_message_id,
    lockedBy: row.locked_by,
    leaseUntil: row.lease_until,
    lastSheetNo: row.last_sheet_no,
    lastRowNo: Number(row.last_row_no),
    validRows: Number(row.valid_rows),
    invalidRows: Number(row.invalid_rows),
    failureReason: row.failure_reason,
  };
}

async function enqueueResume(
  client: PoolClient,
  envelope: ProcessRequestedEnvelope,
  minimumRepublishMs: number,
): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO ledger.outbox (id, routing_key, payload)
     VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (id) DO UPDATE SET published_at = NULL, created_at = now()
     WHERE ledger.outbox.published_at IS NOT NULL
       AND ($4::double precision = 0
         OR ledger.outbox.published_at <= now() - ($4 * interval '1 millisecond'))`,
    [
      envelope.messageId,
      ROUTING_KEYS.PROCESS_REQUESTED,
      JSON.stringify(envelope),
      minimumRepublishMs,
    ],
  );
  return result.rowCount === 1;
}

export class PostgresProcessingJobRepository implements ProcessingJobRepositoryPort {
  constructor(private readonly pool: Pool) {}

  async upsertJob(input: UpsertProcessingJobInput): Promise<ProcessingJobRecord> {
    const result = await this.pool.query<ProcessingJobRow>(
      `INSERT INTO ledger.processing_jobs (job_id, file_name, status, attempt, command_message_id)
       VALUES ($1, $2, 'QUEUED', $3, $4)
       ON CONFLICT (job_id) DO UPDATE
         SET status = CASE
               WHEN ledger.processing_jobs.status = 'FAILED'
                AND EXCLUDED.attempt > ledger.processing_jobs.attempt
               THEN 'QUEUED'
               ELSE ledger.processing_jobs.status
             END,
             attempt = CASE
               WHEN ledger.processing_jobs.status = 'FAILED'
                AND EXCLUDED.attempt > ledger.processing_jobs.attempt
               THEN EXCLUDED.attempt
               ELSE ledger.processing_jobs.attempt
             END,
             command_message_id = CASE
               WHEN ledger.processing_jobs.status = 'FAILED'
                AND EXCLUDED.attempt > ledger.processing_jobs.attempt
               THEN EXCLUDED.command_message_id
               ELSE ledger.processing_jobs.command_message_id
             END,
             failure_reason = CASE
               WHEN ledger.processing_jobs.status = 'FAILED'
                AND EXCLUDED.attempt > ledger.processing_jobs.attempt
               THEN NULL
               ELSE ledger.processing_jobs.failure_reason
             END
       RETURNING *`,
      [input.jobId, input.fileName, input.attempt, input.commandMessageId],
    );

    const row = result.rows[0];
    if (!row) {
      throw new Error(`Failed to upsert processing job ${input.jobId}`);
    }
    return mapRow(row);
  }

  async acquireLease(input: AcquireLeaseInput): Promise<ProcessingJobRecord | null> {
    const result = await this.pool.query<ProcessingJobRow>(
      `UPDATE ledger.processing_jobs
          SET status = 'PROCESSING',
              locked_by = $1,
              lease_until = now() + ($2 * interval '1 millisecond')
        WHERE job_id = $3
          AND attempt = $4
          AND status IN ('QUEUED', 'PROCESSING')
          AND (lease_until IS NULL OR lease_until < now())
        RETURNING *`,
      [input.workerId, input.leaseDurationMs, input.jobId, input.attempt],
    );

    const row = result.rows[0];
    return row ? mapRow(row) : null;
  }

  async renewLease(input: AcquireLeaseInput): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE ledger.processing_jobs
          SET lease_until = clock_timestamp() + ($1 * interval '1 millisecond')
        WHERE job_id = $2
          AND locked_by = $3
          AND attempt = $4
          AND status = 'PROCESSING'`,
      [input.leaseDurationMs, input.jobId, input.workerId, input.attempt],
    );
    return result.rowCount === 1;
  }

  async releaseLease(input: { readonly jobId: string; readonly workerId: string }): Promise<void> {
    await this.pool.query(
      `UPDATE ledger.processing_jobs
          SET locked_by = NULL,
              lease_until = NULL
        WHERE job_id = $1
          AND locked_by = $2
          AND status = 'PROCESSING'`,
      [input.jobId, input.workerId],
    );
  }

  async emitProgressEvent(envelope: ProcessProgressedEnvelope): Promise<void> {
    await this.pool.query(
      `INSERT INTO ledger.outbox (id, routing_key, payload)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (id) DO NOTHING`,
      [envelope.messageId, ROUTING_KEYS.PROCESS_PROGRESSED, JSON.stringify(envelope)],
    );
  }

  async completeJob(input: CompleteJobInput): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const update = await client.query(
        `UPDATE ledger.processing_jobs
            SET status = $1,
                locked_by = NULL,
                lease_until = NULL
          WHERE job_id = $2
            AND locked_by = $3
            AND attempt = $4
            AND status = 'PROCESSING'`,
        [input.status, input.jobId, input.workerId, input.attempt],
      );

      if (update.rowCount === 0) {
        await client.query('ROLLBACK');
        return false;
      }

      await client.query(
        `INSERT INTO ledger.outbox (id, routing_key, payload)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [input.envelope.messageId, ROUTING_KEYS.PROCESS_COMPLETED, JSON.stringify(input.envelope)],
      );

      await client.query('COMMIT');
      return true;
    } catch (err: unknown) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async failJob(input: FailJobInput): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const update = await client.query(
        `UPDATE ledger.processing_jobs
            SET status = 'FAILED',
                failure_reason = $1,
                locked_by = NULL,
                lease_until = NULL
          WHERE job_id = $2
            AND locked_by = $3
            AND attempt = $4
            AND status = 'PROCESSING'`,
        [input.failureReason, input.jobId, input.workerId, input.attempt],
      );

      if (update.rowCount === 0) {
        await client.query('ROLLBACK');
        return false;
      }

      await client.query(
        `INSERT INTO ledger.outbox (id, routing_key, payload)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [input.envelope.messageId, ROUTING_KEYS.PROCESS_FAILED, JSON.stringify(input.envelope)],
      );

      await client.query('COMMIT');
      return true;
    } catch (err: unknown) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async reemitTerminalEvent(input: {
    readonly routingKey: RoutingKey;
    readonly envelope: ProcessCompletedEnvelope | ProcessFailedEnvelope;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO ledger.outbox (id, routing_key, payload)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (id) DO NOTHING`,
      [input.envelope.messageId, input.routingKey, JSON.stringify(input.envelope)],
    );
  }

  async releaseLeaseAndEnqueueResume(input: ReleaseAndResumeInput): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const update = await client.query(
        `UPDATE ledger.processing_jobs
            SET locked_by = NULL,
                lease_until = NULL
          WHERE job_id = $1
            AND locked_by = $2
            AND attempt = $3
            AND status = 'PROCESSING'`,
        [input.jobId, input.workerId, input.attempt],
      );

      if (update.rowCount === 0) {
        await client.query('ROLLBACK');
        return false;
      }

      // The previous publication may itself be the delivery being stopped.
      await enqueueResume(client, input.envelope, 0);

      await client.query('COMMIT');
      return true;
    } catch (err: unknown) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async recoverAbandonedJobs(
    afterJobId: string | null,
    limit: number,
    minimumRepublishMs: number,
  ): Promise<{ nextAfterJobId: string | null; enqueued: number }> {
    const client = await this.pool.connect();
    let discardClient = false;
    try {
      await client.query('BEGIN');
      // Serialize recovery with lease acquisition and fenced batch commits (§5.1).
      const { rows } = await client.query<ProcessingJobRow>(
        `SELECT *
           FROM ledger.processing_jobs
          WHERE status = 'PROCESSING'
            AND (lease_until IS NULL OR lease_until <= now())
            AND ($1::uuid IS NULL OR job_id > $1)
          ORDER BY job_id
          LIMIT $2
          FOR UPDATE SKIP LOCKED`,
        [afterJobId, limit],
      );

      let enqueued = 0;
      for (const row of rows) {
        if (row.locked_by !== null || row.lease_until !== null) {
          await client.query(
            `UPDATE ledger.processing_jobs
                SET locked_by = NULL, lease_until = NULL
              WHERE job_id = $1`,
            [row.job_id],
          );
        }

        const job = mapRow(row);
        const envelope = buildResumeCommand({ ...job, storageKey: `imports/${job.jobId}/source` });
        if (await enqueueResume(client, envelope, minimumRepublishMs)) {
          enqueued += 1;
        }
      }

      await client.query('COMMIT');
      return {
        nextAfterJobId: rows.length === limit ? (rows.at(-1)?.job_id ?? null) : null,
        enqueued,
      };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discardClient = true;
      }
      throw error;
    } finally {
      client.release(discardClient);
    }
  }

  async markFailedFromDlq(input: MarkFailedFromDlqInput): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      await client.query(
        `INSERT INTO ledger.processing_jobs (job_id, file_name, status, attempt, command_message_id)
         VALUES ($1, $2, 'QUEUED', $3, $4)
         ON CONFLICT (job_id) DO NOTHING`,
        [input.jobId, input.fileName, input.attempt, input.commandMessageId],
      );

      const update = await client.query<{ valid_rows: string; invalid_rows: string }>(
        `UPDATE ledger.processing_jobs
            SET status = 'FAILED',
                attempt = GREATEST(attempt, $3),
                command_message_id = CASE
                  WHEN $3 > attempt THEN $4
                  ELSE command_message_id
                END,
                failure_reason = $1,
                locked_by = NULL,
                lease_until = NULL
          WHERE job_id = $2
            AND (
              (status IN ('QUEUED', 'PROCESSING') AND attempt <= $3)
              OR (status = 'FAILED' AND attempt < $3)
            )
          RETURNING valid_rows, invalid_rows`,
        [input.failureReason, input.jobId, input.attempt, input.commandMessageId],
      );

      const row = update.rows[0];
      if (!row) {
        await client.query('COMMIT');
        return false;
      }

      const envelope = input.buildEnvelope({
        validRows: Number(row.valid_rows),
        invalidRows: Number(row.invalid_rows),
      });

      await client.query(
        `INSERT INTO ledger.outbox (id, routing_key, payload)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [envelope.messageId, ROUTING_KEYS.PROCESS_FAILED, JSON.stringify(envelope)],
      );

      await client.query('COMMIT');
      return true;
    } catch (err: unknown) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
