import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { LeaseLostError } from '../../apps/processing-service/src/application/errors.js';
import { PostgresBatchWriter } from '../../apps/processing-service/src/infrastructure/postgres/batch-writer.js';
import { cleanupJobData, createLedgerTestPool, newJobId } from './test-helpers.js';

describe('P2-05 Fenced PostgreSQL COPY BatchWriter', () => {
  let pool: Pool;
  let writer: PostgresBatchWriter;
  const createdJobIds: string[] = [];

  beforeAll(() => {
    pool = createLedgerTestPool();
    writer = new PostgresBatchWriter(pool);
  });

  afterAll(async () => {
    await cleanupJobData(pool, createdJobIds);
    await pool.end();
  });

  async function seedProcessingJob(workerId: string): Promise<string> {
    const jobId = newJobId();
    createdJobIds.push(jobId);
    await pool.query(
      `INSERT INTO ledger.processing_jobs
         (job_id, file_name, status, attempt, command_message_id, locked_by, lease_until, last_sheet_no, last_row_no)
       VALUES ($1, 'sample.csv', 'PROCESSING', 1, $2, $3, now() + interval '2 minutes', 0, 0)`,
      [jobId, randomUUID(), workerId],
    );
    return jobId;
  }

  it('AC-12: commits valid rows, error rows, and (sheet_no, row_no) checkpoint atomically and rolls back on unique violation', async () => {
    const jobId = await seedProcessingJob('worker-1');

    const res = await writer.writeBatch({
      jobId,
      workerId: 'worker-1',
      expectedSheetNo: 0,
      expectedRowNo: 0,
      newSheetNo: 1,
      newRowNo: 3,
      leaseDurationMs: 120_000,
      validRows: [
        {
          sheetNo: 1,
          rowNo: 2,
          occurredAt: new Date('2020-03-21T03:20:11.000Z'),
          occurredAtIso: '2020-03-21T10:20:11+07:00',
          content: 'Tab\tNewline\nBackslash\\End',
          amount: 100000n,
          type: 'DEPOSIT',
        },
      ],
      errorRows: [
        {
          sheetNo: 1,
          sheetName: 'Sheet1',
          rowNo: 3,
          rawData: { date: '31/02/2020 10:00:00', content: 'bad', amount: '0', type: 'Deposit' },
          errors: [
            { field: 'date', code: 'INVALID_DATE', message: 'Invalid calendar date' },
            { field: 'amount', code: 'INVALID_AMOUNT', message: 'Amount cannot be zero' },
          ],
        },
      ],
    });

    expect(res).toEqual({
      validRows: 1,
      invalidRows: 1,
      lastSheetNo: 1,
      lastRowNo: 3,
    });

    const txRows = await pool.query<{ content: string; amount: string; type: string }>(
      'SELECT content, amount, type FROM ledger.transactions WHERE job_id = $1',
      [jobId],
    );
    expect(txRows.rows).toEqual([
      { content: 'Tab\tNewline\nBackslash\\End', amount: '100000', type: 'DEPOSIT' },
    ]);

    const errRows = await pool.query<{ sheet_no: number; row_no: string }>(
      'SELECT sheet_no, row_no FROM ledger.row_errors WHERE job_id = $1',
      [jobId],
    );
    expect(errRows.rows).toEqual([{ sheet_no: 1, row_no: '3' }]);

    // Attempt a batch containing duplicate (job_id, sheet_no, row_no) -> must roll back entire batch.
    await expect(
      writer.writeBatch({
        jobId,
        workerId: 'worker-1',
        expectedSheetNo: 1,
        expectedRowNo: 3,
        newSheetNo: 1,
        newRowNo: 5,
        leaseDurationMs: 120_000,
        validRows: [
          {
            sheetNo: 1,
            rowNo: 4,
            occurredAt: new Date('2020-03-21T03:20:11.000Z'),
            occurredAtIso: '2020-03-21T10:20:11+07:00',
            content: 'Should roll back',
            amount: 50000n,
            type: 'DEPOSIT',
          },
          {
            sheetNo: 1,
            rowNo: 2, // Duplicate of already-committed row (1, 2)
            occurredAt: new Date('2020-03-21T03:20:11.000Z'),
            occurredAtIso: '2020-03-21T10:20:11+07:00',
            content: 'Duplicate key',
            amount: 50000n,
            type: 'DEPOSIT',
          },
        ],
        errorRows: [],
      }),
    ).rejects.toThrow();

    const afterRollbackCount = await pool.query<{ cnt: string }>(
      'SELECT count(*) AS cnt FROM ledger.transactions WHERE job_id = $1',
      [jobId],
    );
    expect(Number(afterRollbackCount.rows[0]?.cnt)).toBe(1);

    const jobAfterRollback = await pool.query<{ last_sheet_no: number; last_row_no: string }>(
      'SELECT last_sheet_no, last_row_no FROM ledger.processing_jobs WHERE job_id = $1',
      [jobId],
    );
    expect(jobAfterRollback.rows[0]).toEqual({ last_sheet_no: 1, last_row_no: '3' });
  });

  it('AC-13: blocks zombie worker before COPY when lease was taken over by another worker', async () => {
    const jobId = await seedProcessingJob('worker-B');

    await expect(
      writer.writeBatch({
        jobId,
        workerId: 'worker-A-zombie',
        expectedSheetNo: 0,
        expectedRowNo: 0,
        newSheetNo: 1,
        newRowNo: 2,
        leaseDurationMs: 120_000,
        validRows: [
          {
            sheetNo: 1,
            rowNo: 2,
            occurredAt: new Date('2020-03-21T03:20:11.000Z'),
            occurredAtIso: '2020-03-21T10:20:11+07:00',
            content: 'Must never be inserted',
            amount: 100000n,
            type: 'DEPOSIT',
          },
        ],
        errorRows: [
          {
            sheetNo: 1,
            sheetName: null,
            rowNo: 3,
            rawData: { date: 'bad' },
            errors: [{ field: 'date', code: 'INVALID_DATE', message: 'bad' }],
          },
        ],
      }),
    ).rejects.toBeInstanceOf(LeaseLostError);

    const txCount = await pool.query<{ cnt: string }>(
      'SELECT count(*) AS cnt FROM ledger.transactions WHERE job_id = $1',
      [jobId],
    );
    const errCount = await pool.query<{ cnt: string }>(
      'SELECT count(*) AS cnt FROM ledger.row_errors WHERE job_id = $1',
      [jobId],
    );
    expect(Number(txCount.rows[0]?.cnt)).toBe(0);
    expect(Number(errCount.rows[0]?.cnt)).toBe(0);
  });
});
