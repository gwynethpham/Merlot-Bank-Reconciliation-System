import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Pool, PoolClient } from 'pg';
import { from as copyFrom } from 'pg-copy-streams';
import { LeaseLostError } from '../../application/errors.js';
import type {
  BatchWriteInput,
  BatchWriteResult,
  BatchWriterPort,
  RowErrorRecord,
} from '../../application/ports/batch-writer.port.js';
import type { ValidatedTransaction } from '../../domain/index.js';

interface FencingRow {
  readonly valid_rows: string;
  readonly invalid_rows: string;
  readonly last_sheet_no: number;
  readonly last_row_no: string;
}

/**
 * Escapes a value for PostgreSQL COPY ... WITH (FORMAT text).
 * Backslash, tab, newline, and carriage return are escaped; NULL is represented as \N.
 */
export function escapePgCopyText(value: string | null): string {
  if (value === null) {
    return '\\N';
  }
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('\t', '\\t')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r');
}

function* generateTransactionLines(
  jobId: string,
  rows: readonly ValidatedTransaction[],
): Generator<string> {
  for (const tx of rows) {
    yield (
      [
        escapePgCopyText(jobId),
        String(tx.sheetNo),
        String(tx.rowNo),
        escapePgCopyText(tx.occurredAtIso),
        escapePgCopyText(tx.content),
        tx.amount.toString(),
        escapePgCopyText(tx.type),
      ].join('\t') + '\n'
    );
  }
}

function sanitizeJsonForPg(value: unknown): string {
  // PostgreSQL jsonb forbids \u0000 NUL codepoints; replace them so invalid rows never abort COPY.
  return JSON.stringify(value).replaceAll('\\u0000', '\\ufffd');
}

function* generateRowErrorLines(jobId: string, rows: readonly RowErrorRecord[]): Generator<string> {
  for (const row of rows) {
    yield (
      [
        escapePgCopyText(jobId),
        String(row.sheetNo),
        escapePgCopyText(row.sheetName),
        String(row.rowNo),
        escapePgCopyText(sanitizeJsonForPg(row.rawData)),
        escapePgCopyText(sanitizeJsonForPg(row.errors)),
      ].join('\t') + '\n'
    );
  }
}

async function copyTransactions(
  client: PoolClient,
  jobId: string,
  rows: readonly ValidatedTransaction[],
): Promise<void> {
  if (rows.length === 0) {
    return;
  }
  const copyStream = client.query(
    copyFrom(
      'COPY ledger.transactions (job_id, sheet_no, row_no, occurred_at, content, amount, type) FROM STDIN WITH (FORMAT text)',
    ),
  );
  await pipeline(Readable.from(generateTransactionLines(jobId, rows)), copyStream);
}

async function copyRowErrors(
  client: PoolClient,
  jobId: string,
  rows: readonly RowErrorRecord[],
): Promise<void> {
  if (rows.length === 0) {
    return;
  }
  const copyStream = client.query(
    copyFrom(
      'COPY ledger.row_errors (job_id, sheet_no, sheet_name, row_no, raw_data, errors) FROM STDIN WITH (FORMAT text)',
    ),
  );
  await pipeline(Readable.from(generateRowErrorLines(jobId, rows)), copyStream);
}

/**
 * Fenced PostgreSQL BatchWriter per docs/instruction.md §3.2 step 4 & §5.1 rule 4:
 * 1. BEGIN
 * 2. Fencing UPDATE on ledger.processing_jobs checking locked_by and (last_sheet_no, last_row_no)
 *    — 0 rows => ROLLBACK and throw LeaseLostError before streaming any rows
 * 3. COPY valid rows into ledger.transactions and invalid rows into ledger.row_errors
 * 4. COMMIT
 */
export class PostgresBatchWriter implements BatchWriterPort {
  constructor(private readonly pool: Pool) {}

  async writeBatch(input: BatchWriteInput): Promise<BatchWriteResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const updateResult = await client.query<FencingRow>(
        `UPDATE ledger.processing_jobs
            SET last_sheet_no = $1,
                last_row_no   = $2,
                valid_rows    = valid_rows + $3,
                invalid_rows  = invalid_rows + $4,
                lease_until   = now() + ($5 * interval '1 millisecond')
          WHERE job_id = $6
            AND locked_by = $7
            AND status = 'PROCESSING'
            AND last_sheet_no = $8
            AND last_row_no = $9
          RETURNING valid_rows, invalid_rows, last_sheet_no, last_row_no`,
        [
          input.newSheetNo,
          input.newRowNo,
          input.validRows.length,
          input.errorRows.length,
          input.leaseDurationMs,
          input.jobId,
          input.workerId,
          input.expectedSheetNo,
          input.expectedRowNo,
        ],
      );

      if (updateResult.rowCount === 0 || !updateResult.rows[0]) {
        await client.query('ROLLBACK');
        throw new LeaseLostError(input.jobId, input.workerId);
      }

      await copyTransactions(client, input.jobId, input.validRows);
      await copyRowErrors(client, input.jobId, input.errorRows);

      await client.query('COMMIT');

      const row = updateResult.rows[0];
      return {
        validRows: Number(row.valid_rows),
        invalidRows: Number(row.invalid_rows),
        lastSheetNo: row.last_sheet_no,
        lastRowNo: Number(row.last_row_no),
      };
    } catch (err: unknown) {
      if (!(err instanceof LeaseLostError)) {
        await client.query('ROLLBACK').catch(() => undefined);
      }
      throw err;
    } finally {
      client.release();
    }
  }
}
