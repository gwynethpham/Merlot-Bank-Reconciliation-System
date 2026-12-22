import type { ErrorRowDto, RowFieldError } from '@bankrec/contracts';
import type { Pool } from 'pg';
import Cursor from 'pg-cursor';
import { z } from 'zod';

export const ROW_ERRORS_READER_TOKEN = Symbol('ROW_ERRORS_READER');

export interface ErrorRowCursor {
  readonly sheetNo: number;
  readonly rowNo: number;
}

const CursorPayloadSchema = z.object({
  sheetNo: z.number().int().positive(),
  rowNo: z.number().int().positive(),
});

export function encodeErrorCursor(cursor: ErrorRowCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeErrorCursor(raw: string): ErrorRowCursor | null {
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed = CursorPayloadSchema.safeParse(JSON.parse(decoded));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

interface DbErrorRow {
  readonly sheet_no: number;
  readonly sheet_name: string | null;
  readonly row_no: string;
  readonly raw_data: Record<string, unknown>;
  readonly errors: RowFieldError[];
}

function mapDbRow(row: DbErrorRow): ErrorRowDto {
  return {
    sheetNo: row.sheet_no,
    sheetName: row.sheet_name,
    rowNo: Number(row.row_no),
    rawData: row.raw_data,
    errors: row.errors,
  };
}

export interface ErrorPageResult {
  readonly items: readonly ErrorRowDto[];
  readonly nextCursor: string | null;
}

export class RowErrorsReader {
  constructor(private readonly pool: Pool) {}

  async listPage(
    jobId: string,
    options: { readonly cursor?: ErrorRowCursor; readonly limit: number },
  ): Promise<ErrorPageResult> {
    const fetchLimit = options.limit + 1;

    const result = options.cursor
      ? await this.pool.query<DbErrorRow>(
          `SELECT sheet_no, sheet_name, row_no, raw_data, errors
             FROM ledger.row_errors
            WHERE job_id = $1
              AND (sheet_no, row_no) > ($2::int, $3::bigint)
            ORDER BY sheet_no ASC, row_no ASC
            LIMIT $4`,
          [jobId, options.cursor.sheetNo, options.cursor.rowNo, fetchLimit],
        )
      : await this.pool.query<DbErrorRow>(
          `SELECT sheet_no, sheet_name, row_no, raw_data, errors
             FROM ledger.row_errors
            WHERE job_id = $1
            ORDER BY sheet_no ASC, row_no ASC
            LIMIT $2`,
          [jobId, fetchLimit],
        );

    const hasMore = result.rows.length > options.limit;
    const pageRows = hasMore ? result.rows.slice(0, options.limit) : result.rows;
    const items = pageRows.map(mapDbRow);
    const lastItem = items[items.length - 1];
    const nextCursor =
      hasMore && lastItem
        ? encodeErrorCursor({ sheetNo: lastItem.sheetNo, rowNo: lastItem.rowNo })
        : null;

    return { items, nextCursor };
  }

  /**
   * Streams error rows in (sheet_no, row_no) order using a PostgreSQL cursor
   * so large error reports never buffer all rows in memory.
   */
  async *streamByJobId(
    jobId: string,
    options?: { readonly fetchSize?: number; readonly signal?: AbortSignal },
  ): AsyncIterable<ErrorRowDto> {
    const fetchSize = options?.fetchSize ?? 500;
    const signal = options?.signal;
    const client = await this.pool.connect();
    const cursor = client.query(
      new Cursor<DbErrorRow>(
        `SELECT sheet_no, sheet_name, row_no, raw_data, errors
           FROM ledger.row_errors
          WHERE job_id = $1
          ORDER BY sheet_no ASC, row_no ASC`,
        [jobId],
      ),
    );

    try {
      while (!signal?.aborted) {
        const rows = await cursor.read(fetchSize);
        if (rows.length === 0) {
          break;
        }
        for (const row of rows) {
          if (signal?.aborted) {
            return;
          }
          yield mapDbRow(row);
        }
      }
    } finally {
      await cursor.close().catch(() => undefined);
      client.release();
    }
  }
}
