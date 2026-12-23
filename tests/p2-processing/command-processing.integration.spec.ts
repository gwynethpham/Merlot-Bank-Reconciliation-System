import {
  ENVELOPE_VERSION,
  ROUTING_KEYS,
  commandMessageId,
  type ProcessRequestedEnvelope,
} from '@bankrec/contracts';
import ExcelJS from 'exceljs';
import type { Pool } from 'pg';
import type {
  BatchWriteInput,
  BatchWriteResult,
  BatchWriterPort,
} from '../../apps/processing-service/src/application/ports/batch-writer.port.js';
import { ProcessImportUseCase } from '../../apps/processing-service/src/application/process-import.use-case.js';
import { buildMultiSheetXlsxBuffer } from '../../apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.fixture.js';
import { ParserRegistry } from '../../apps/processing-service/src/infrastructure/parsers/parser.registry.js';
import { PostgresBatchWriter } from '../../apps/processing-service/src/infrastructure/postgres/batch-writer.js';
import { PostgresProcessingJobRepository } from '../../apps/processing-service/src/infrastructure/postgres/processing-job.repository.js';
import { S3ObjectReader } from '../../apps/processing-service/src/infrastructure/s3/object-reader.js';
import {
  cleanupJobData,
  createLedgerTestPool,
  getS3Config,
  newJobId,
  uploadTestObject,
} from './test-helpers.js';

function buildCommandEnvelope(
  jobId: string,
  fileName: string,
  storageKey: string,
  attempt = 1,
): ProcessRequestedEnvelope {
  return {
    messageId: commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, attempt),
    type: ROUTING_KEYS.PROCESS_REQUESTED,
    version: ENVELOPE_VERSION,
    correlationId: jobId,
    causationId: null,
    seq: 1,
    occurredAt: new Date().toISOString(),
    payload: {
      jobId,
      fileName,
      storageKey,
      attempt,
    },
  };
}

describe('P2-06 Command Processing: 10k CSV, 2-Sheet XLSX, Resume Across Sheet Boundary & Corrupt Files', () => {
  let pool: Pool;
  let objectReader: S3ObjectReader;
  let jobRepo: PostgresProcessingJobRepository;
  let batchWriter: PostgresBatchWriter;
  let parserRegistry: ParserRegistry;
  const createdJobIds: string[] = [];

  beforeAll(() => {
    pool = createLedgerTestPool();
    objectReader = new S3ObjectReader(getS3Config());
    jobRepo = new PostgresProcessingJobRepository(pool);
    batchWriter = new PostgresBatchWriter(pool);
    parserRegistry = new ParserRegistry();
  });

  afterAll(async () => {
    await cleanupJobData(pool, createdJobIds);
    objectReader.destroy();
    await pool.end();
  });

  it('AC-14: processes a 10,000-row CSV and a 2-sheet XLSX end-to-end and handles duplicate delivery idempotently', async () => {
    // 1. 10,000-row CSV (9,995 valid + 5 invalid)
    const csvJobId = newJobId();
    createdJobIds.push(csvJobId);
    const csvLines = ['date,content,amount,type'];
    for (let i = 1; i <= 9995; i += 1) {
      csvLines.push(`21/03/2020 10:20:11,Row ${i},+100.000,Deposit`);
    }
    for (let i = 1; i <= 5; i += 1) {
      csvLines.push(`31/02/2020 10:20:11,Bad row ${i},0,Deposit`);
    }
    const csvKey = `imports/${csvJobId}/source`;
    await uploadTestObject(csvKey, Buffer.from(csvLines.join('\n'), 'utf8'));

    const useCase = new ProcessImportUseCase(jobRepo, batchWriter, objectReader, parserRegistry, {
      batchSize: 10_000,
      leaseDurationMs: 120_000,
    });

    const cmd = buildCommandEnvelope(csvJobId, '10k.csv', csvKey);
    const disp1 = await useCase.execute(cmd, { workerId: 'worker-1', shouldStop: () => false });
    expect(disp1).toBe('ACK');

    // Deliver the exact same command a second time -> zero duplicate rows.
    const disp2 = await useCase.execute(cmd, { workerId: 'worker-2', shouldStop: () => false });
    expect(disp2).toBe('ACK');

    const txCount = await pool.query<{ cnt: string }>(
      'SELECT count(*) AS cnt FROM ledger.transactions WHERE job_id = $1',
      [csvJobId],
    );
    const errCount = await pool.query<{ cnt: string }>(
      'SELECT count(*) AS cnt FROM ledger.row_errors WHERE job_id = $1',
      [csvJobId],
    );
    const jobRow = await pool.query<{ status: string; valid_rows: string; invalid_rows: string }>(
      'SELECT status, valid_rows, invalid_rows FROM ledger.processing_jobs WHERE job_id = $1',
      [csvJobId],
    );
    expect(Number(txCount.rows[0]?.cnt)).toBe(9995);
    expect(Number(errCount.rows[0]?.cnt)).toBe(5);
    expect(jobRow.rows[0]).toEqual({
      status: 'COMPLETED_WITH_ERRORS',
      valid_rows: '9995',
      invalid_rows: '5',
    });

    const outboxCompleted = await pool.query<{ routing_key: string }>(
      `SELECT routing_key FROM ledger.outbox WHERE payload->>'correlationId' = $1 AND routing_key = $2`,
      [csvJobId, ROUTING_KEYS.PROCESS_COMPLETED],
    );
    expect(outboxCompleted.rows.length).toBeGreaterThanOrEqual(1);

    // 2. 2-sheet XLSX
    const xlsxJobId = newJobId();
    createdJobIds.push(xlsxJobId);
    const xlsxKey = `imports/${xlsxJobId}/source`;
    await uploadTestObject(xlsxKey, await buildMultiSheetXlsxBuffer(4));

    const xlsxDisp = await useCase.execute(
      buildCommandEnvelope(xlsxJobId, 'two-sheets.xlsx', xlsxKey),
      {
        workerId: 'worker-1',
        shouldStop: () => false,
      },
    );
    expect(xlsxDisp).toBe('ACK');

    const sheets = await pool.query<{ sheet_no: number; cnt: string }>(
      'SELECT sheet_no, count(*) AS cnt FROM ledger.transactions WHERE job_id = $1 GROUP BY sheet_no ORDER BY sheet_no',
      [xlsxJobId],
    );
    expect(sheets.rows).toEqual([
      { sheet_no: 1, cnt: '4' },
      { sheet_no: 2, cnt: '4' },
    ]);
  });

  it('AC-15: resumes mid-file crash across a sheet boundary with zero gaps and zero duplicates', async () => {
    const jobId = newJobId();
    createdJobIds.push(jobId);
    const storageKey = `imports/${jobId}/source`;
    // 5 rows on Sheet 1 + 5 rows on Sheet 2 = 10 rows total.
    await uploadTestObject(storageKey, await buildMultiSheetXlsxBuffer(5));

    // Worker 1 commits batch 1 (3 rows on Sheet 1) and batch 2 (2 rows on Sheet 1 + 1 row on Sheet 2),
    // then crashes before batch 3.
    let committedBatches = 0;
    const crashingWriter: BatchWriterPort = {
      writeBatch: async (input: BatchWriteInput): Promise<BatchWriteResult> => {
        if (committedBatches >= 2) {
          throw new Error('Simulated worker crash mid-file across sheet boundary');
        }
        const result = await batchWriter.writeBatch(input);
        committedBatches += 1;
        return result;
      },
    };

    const worker1UseCase = new ProcessImportUseCase(
      jobRepo,
      crashingWriter,
      objectReader,
      parserRegistry,
      { batchSize: 3, leaseDurationMs: 120_000 },
    );

    const cmd = buildCommandEnvelope(jobId, 'resume-sheets.xlsx', storageKey);
    const disp1 = await worker1UseCase.execute(cmd, {
      workerId: 'worker-crash',
      shouldStop: () => false,
    });
    expect(disp1).toBe('NACK_REQUEUE');

    // Verify checkpoint crossed into Sheet 2 (sheet_no = 2, row_no = 2) and 6 rows committed so far.
    const midJob = await pool.query<{
      last_sheet_no: number;
      last_row_no: string;
      valid_rows: string;
    }>(
      'SELECT last_sheet_no, last_row_no, valid_rows FROM ledger.processing_jobs WHERE job_id = $1',
      [jobId],
    );
    expect(midJob.rows[0]).toEqual({ last_sheet_no: 2, last_row_no: '2', valid_rows: '6' });

    // Worker 2 resumes from the checkpoint pair and completes remaining rows on Sheet 2.
    const worker2UseCase = new ProcessImportUseCase(
      jobRepo,
      batchWriter,
      objectReader,
      parserRegistry,
      { batchSize: 3, leaseDurationMs: 120_000 },
    );
    const disp2 = await worker2UseCase.execute(cmd, {
      workerId: 'worker-resume',
      shouldStop: () => false,
    });
    expect(disp2).toBe('ACK');

    const rows = await pool.query<{ sheet_no: number; row_no: string }>(
      'SELECT sheet_no, row_no FROM ledger.transactions WHERE job_id = $1 ORDER BY sheet_no, row_no',
      [jobId],
    );
    expect(rows.rows).toHaveLength(10);
    expect(rows.rows.map((r) => `${r.sheet_no}:${r.row_no}`)).toEqual([
      '1:2',
      '1:3',
      '1:4',
      '1:5',
      '1:6',
      '2:2',
      '2:3',
      '2:4',
      '2:5',
      '2:6',
    ]);
  });

  it('AC-4: fails an XLSX with a missing later header before committing any ledger rows', async () => {
    const workbook = new ExcelJS.Workbook();
    const firstSheet = workbook.addWorksheet('Transactions');
    firstSheet.addRow(['date', 'content', 'amount', 'type']);
    for (let index = 0; index < 3; index += 1) {
      firstSheet.addRow(['21/03/2020 10:20:11', 'Valid deposit', 100000, 'Deposit']);
      firstSheet.addRow(['31/02/2020 10:20:11', 'Invalid deposit', 100000, 'Deposit']);
    }
    workbook.addWorksheet('Blank');
    workbook.addWorksheet('Missing type').addRow(['date', 'content', 'amount']);

    const jobId = newJobId();
    createdJobIds.push(jobId);
    const storageKey = `imports/${jobId}/source`;
    await uploadTestObject(storageKey, Buffer.from(await workbook.xlsx.writeBuffer()));
    const useCase = new ProcessImportUseCase(jobRepo, batchWriter, objectReader, parserRegistry, {
      batchSize: 2,
      leaseDurationMs: 120_000,
    });
    const disposition = await useCase.execute(
      buildCommandEnvelope(jobId, 'missing-later-header.xlsx', storageKey),
      { workerId: 'worker-xlsx-header', shouldStop: () => false },
    );

    const job = await pool.query(
      `SELECT status, failure_reason, valid_rows, invalid_rows
       FROM ledger.processing_jobs WHERE job_id = $1`,
      [jobId],
    );
    const counts = await pool.query(
      `SELECT
       (SELECT count(*) FROM ledger.transactions WHERE job_id = $1) AS transactions,
       (SELECT count(*) FROM ledger.row_errors WHERE job_id = $1) AS row_errors`,
      [jobId],
    );
    const failureEvents = await pool.query(
      `SELECT payload->'payload'->>'failureReason' AS reason
       FROM ledger.outbox WHERE payload->>'correlationId' = $1 AND routing_key = $2`,
      [jobId, ROUTING_KEYS.PROCESS_FAILED],
    );

    expect(disposition).toBe('ACK');
    expect(counts.rows).toEqual([{ transactions: '0', row_errors: '0' }]);
    expect(job.rows).toEqual([
      { status: 'FAILED', failure_reason: 'INVALID_HEADER', valid_rows: '0', invalid_rows: '0' },
    ]);
    expect(failureEvents.rows).toEqual([{ reason: 'INVALID_HEADER' }]);
  });

  it('AC-17: marks corrupt/bad-header/legacy-.xls files FAILED immediately and acks without redelivery', async () => {
    const useCase = new ProcessImportUseCase(jobRepo, batchWriter, objectReader, parserRegistry, {
      batchSize: 100,
      leaseDurationMs: 120_000,
    });

    const badHeaderJobId = newJobId();
    createdJobIds.push(badHeaderJobId);
    const badHeaderKey = `imports/${badHeaderJobId}/source`;
    await uploadTestObject(badHeaderKey, Buffer.from('col1,col2\nfoo,bar\n', 'utf8'));

    const dispHeader = await useCase.execute(
      buildCommandEnvelope(badHeaderJobId, 'bad.csv', badHeaderKey),
      { workerId: 'worker-1', shouldStop: () => false },
    );
    expect(dispHeader).toBe('ACK');

    const failedJob = await pool.query<{ status: string; failure_reason: string }>(
      'SELECT status, failure_reason FROM ledger.processing_jobs WHERE job_id = $1',
      [badHeaderJobId],
    );
    expect(failedJob.rows[0]).toEqual({ status: 'FAILED', failure_reason: 'INVALID_HEADER' });

    const outboxFailed = await pool.query<{ payload: { payload: { failureReason: string } } }>(
      `SELECT payload FROM ledger.outbox WHERE payload->>'correlationId' = $1 AND routing_key = $2`,
      [badHeaderJobId, ROUTING_KEYS.PROCESS_FAILED],
    );
    expect(outboxFailed.rows[0]?.payload.payload.failureReason).toBe('INVALID_HEADER');

    const xlsJobId = newJobId();
    createdJobIds.push(xlsJobId);
    const xlsKey = `imports/${xlsJobId}/source`;
    await uploadTestObject(
      xlsKey,
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x01]),
    );

    const dispXls = await useCase.execute(buildCommandEnvelope(xlsJobId, 'legacy.xlsx', xlsKey), {
      workerId: 'worker-1',
      shouldStop: () => false,
    });
    expect(dispXls).toBe('ACK');

    const xlsRow = await pool.query<{ status: string; failure_reason: string }>(
      'SELECT status, failure_reason FROM ledger.processing_jobs WHERE job_id = $1',
      [xlsJobId],
    );
    expect(xlsRow.rows[0]).toEqual({ status: 'FAILED', failure_reason: 'UNSUPPORTED_FILE_TYPE' });
  });
});
