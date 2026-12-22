import {
  ROUTING_KEYS,
  type ProcessCompletedEnvelope,
  type ProcessFailedEnvelope,
  type ProcessProgressedEnvelope,
  type RoutingKey,
} from '@bankrec/contracts';
import type { Pool } from 'pg';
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
          AND status IN ('QUEUED', 'PROCESSING')
          AND (lease_until IS NULL OR lease_until < now())
        RETURNING *`,
      [input.workerId, input.leaseDurationMs, input.jobId],
    );

    const row = result.rows[0];
    return row ? mapRow(row) : null;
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
            AND status = 'PROCESSING'`,
        [input.status, input.jobId, input.workerId],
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
            AND status = 'PROCESSING'`,
        [input.failureReason, input.jobId, input.workerId],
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
            AND status = 'PROCESSING'`,
        [input.jobId, input.workerId],
      );

      if (update.rowCount === 0) {
        await client.query('ROLLBACK');
        return false;
      }

      await client.query(
        `INSERT INTO ledger.outbox (id, routing_key, payload)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [input.envelope.messageId, ROUTING_KEYS.PROCESS_REQUESTED, JSON.stringify(input.envelope)],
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
            AND (status IN ('QUEUED', 'PROCESSING') OR (status = 'FAILED' AND attempt < $3))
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
