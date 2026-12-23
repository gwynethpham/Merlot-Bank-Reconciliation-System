import { randomUUID } from 'node:crypto';
import { AmqpMessageBusAdapter, OutboxRelay } from '@bankrec/common';
import {
  ENVELOPE_VERSION,
  EXCHANGES,
  QUEUES,
  ROUTING_KEYS,
  commandMessageId,
  type ProcessRequestedEnvelope,
} from '@bankrec/contracts';
import type {
  BatchWriteInput,
  BatchWriteResult,
  BatchWriterPort,
} from '../../apps/processing-service/src/application/ports/batch-writer.port.js';
import { ProcessImportUseCase } from '../../apps/processing-service/src/application/process-import.use-case.js';
import { LeaseLostError } from '../../apps/processing-service/src/application/errors.js';
import { buildMultiSheetXlsxBuffer } from '../../apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.fixture.js';
import { ParserRegistry } from '../../apps/processing-service/src/infrastructure/parsers/parser.registry.js';
import { PostgresBatchWriter } from '../../apps/processing-service/src/infrastructure/postgres/batch-writer.js';
import { PostgresProcessingJobRepository } from '../../apps/processing-service/src/infrastructure/postgres/processing-job.repository.js';
import { S3ObjectReader } from '../../apps/processing-service/src/infrastructure/s3/object-reader.js';
import { ProcessCommandConsumer } from '../../apps/processing-service/src/interface/consumers/process-command.consumer.js';
import { startTestcontainersStack, type TestcontainersStack } from './testcontainers-env.js';

function buildCommand(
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

function buildMultipartCsv(
  fileName: string,
  csvContent: string,
): { body: Buffer; contentType: string } {
  const boundary = `----BankRecTCBoundary${randomUUID().replaceAll('-', '')}`;
  const body = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
      `Content-Type: text/csv\r\n\r\n` +
      `${csvContent}\r\n` +
      `--${boundary}--\r\n`,
    'utf8',
  );
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

async function waitForJobStatus(
  baseUrl: string,
  token: string,
  jobId: string,
  expectedStatuses: readonly string[],
  timeoutMs = 20_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let lastBody: Record<string, unknown> = {};
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/v1/imports/${jobId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      lastBody = (await res.json()) as Record<string, unknown>;
      if (typeof lastBody['status'] === 'string' && expectedStatuses.includes(lastBody['status'])) {
        return lastBody;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(
    `Job ${jobId} did not reach ${expectedStatuses.join('|')} within ${timeoutMs}ms; last=${JSON.stringify(lastBody)}`,
  );
}

describe('P4-01 Testcontainers Priority Integration Suite (Tests 1-5)', () => {
  let stack: TestcontainersStack;
  let objectReader: S3ObjectReader;
  let jobRepo: PostgresProcessingJobRepository;
  let batchWriter: PostgresBatchWriter;
  let parserRegistry: ParserRegistry;
  let processingBus: AmqpMessageBusAdapter;
  let ledgerOutboxRelay: OutboxRelay;
  let commandConsumer: ProcessCommandConsumer;

  beforeAll(async () => {
    stack = await startTestcontainersStack();

    objectReader = new S3ObjectReader({
      endpoint: stack.s3Endpoint,
      region: stack.s3Region,
      bucket: stack.s3Bucket,
      accessKeyId: stack.s3AccessKey,
      secretAccessKey: stack.s3SecretKey,
      forcePathStyle: true,
    });
    jobRepo = new PostgresProcessingJobRepository(stack.ledgerPool);
    batchWriter = new PostgresBatchWriter(stack.ledgerPool);
    parserRegistry = new ParserRegistry();

    processingBus = new AmqpMessageBusAdapter({ url: stack.rabbitMqUrl });
    await processingBus.connect();
    await processingBus.assertTopology();

    const useCase = new ProcessImportUseCase(jobRepo, batchWriter, objectReader, parserRegistry, {
      batchSize: 1_000,
      leaseDurationMs: 120_000,
    });
    commandConsumer = new ProcessCommandConsumer(processingBus, useCase, {
      prefetch: 1,
      workerId: 'tc-processing-worker',
      shouldStop: () => false,
    });
    await commandConsumer.start();

    ledgerOutboxRelay = new OutboxRelay({
      schema: 'ledger',
      pool: stack.ledgerPool,
      messageBus: processingBus,
      pollIntervalMs: 100,
      batchSize: 50,
    });
    ledgerOutboxRelay.start();
  }, 180_000);

  afterAll(async () => {
    if (ledgerOutboxRelay) {
      await ledgerOutboxRelay.stop().catch(() => undefined);
    }
    if (commandConsumer) {
      await commandConsumer.stopAccepting().catch(() => undefined);
      await commandConsumer.waitForInFlight().catch(() => undefined);
    }
    if (processingBus) {
      await processingBus.close().catch(() => undefined);
    }
    if (objectReader) {
      objectReader.destroy();
    }
    if (stack) {
      await stack.stop();
    }
  }, 60_000);

  it('AC-1 (#1): delivering the exact same command twice writes rows only once', async () => {
    const jobId = randomUUID();
    const storageKey = `imports/${jobId}/source`;
    const csv = [
      'date,content,amount,type',
      '21/03/2020 10:20:11,TC Valid Deposit,+100.000,Deposit',
      '20/03/2020 20:20:11,TC Valid Withdraw,-50.000,Withdraw',
      '31/02/2020 10:20:11,TC Bad Date,0,Deposit',
    ].join('\n');
    await stack.uploadS3(storageKey, Buffer.from(csv, 'utf8'));

    const cmd = buildCommand(jobId, 'duplicate-cmd.csv', storageKey);
    const publishInput = {
      exchange: EXCHANGES.COMMANDS,
      routingKey: ROUTING_KEYS.PROCESS_REQUESTED,
      payload: cmd,
      messageId: cmd.messageId,
      correlationId: cmd.correlationId,
      type: cmd.type,
    };
    await processingBus.publish(publishInput);
    await processingBus.publish(publishInput);

    const deadline = Date.now() + 15_000;
    let status = '';
    while (Date.now() < deadline) {
      const res = await stack.ledgerPool.query<{ status: string }>(
        'SELECT status FROM ledger.processing_jobs WHERE job_id = $1',
        [jobId],
      );
      status = res.rows[0]?.status ?? '';
      if (status === 'COMPLETED_WITH_ERRORS') {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(status).toBe('COMPLETED_WITH_ERRORS');

    // Give the duplicate redelivery ample time to be consumed and acked idempotently
    await new Promise((resolve) => setTimeout(resolve, 500));

    const txRes = await stack.ledgerPool.query<{ cnt: string }>(
      'SELECT count(*) AS cnt FROM ledger.transactions WHERE job_id = $1',
      [jobId],
    );
    const errRes = await stack.ledgerPool.query<{ cnt: string }>(
      'SELECT count(*) AS cnt FROM ledger.row_errors WHERE job_id = $1',
      [jobId],
    );
    expect(Number(txRes.rows[0]?.cnt)).toBe(2);
    expect(Number(errRes.rows[0]?.cnt)).toBe(1);
    expect(QUEUES.IMPORT_COMMANDS).toBe('import.commands.q');
  }, 60_000);

  it('AC-2 (#2): worker killed mid-file resumes across a sheet boundary with no gap and no duplicate', async () => {
    const jobId = randomUUID();
    const storageKey = `imports/${jobId}/source`;
    // 5 rows on Sheet 1 + 5 rows on Sheet 2 = 10 rows total
    const xlsxBuf = await buildMultiSheetXlsxBuffer(5);
    await stack.uploadS3(storageKey, xlsxBuf);

    // Worker 1 commits batch 1 (3 rows Sheet 1) and batch 2 (2 rows Sheet 1 + 1 row Sheet 2 -> checkpoint 2:2),
    // then crashes before batch 3.
    let committedBatches = 0;
    const crashingWriter: BatchWriterPort = {
      writeBatch: async (input: BatchWriteInput): Promise<BatchWriteResult> => {
        if (committedBatches >= 2) {
          throw new Error('SIMULATED_TESTCONTAINERS_WORKER_CRASH');
        }
        const res = await batchWriter.writeBatch(input);
        committedBatches += 1;
        return res;
      },
    };

    const cmd = buildCommand(jobId, 'multi-sheet.xlsx', storageKey);
    const worker1 = new ProcessImportUseCase(
      jobRepo,
      crashingWriter,
      objectReader,
      parserRegistry,
      { batchSize: 3, leaseDurationMs: 120_000 },
    );

    const disp1 = await worker1.execute(cmd, {
      workerId: 'tc-crash-worker-1',
      shouldStop: () => false,
    });
    expect(disp1).toBe('NACK_REQUEUE');

    const midJob = await stack.ledgerPool.query<{
      last_sheet_no: number;
      last_row_no: string;
      valid_rows: string;
    }>(
      'SELECT last_sheet_no, last_row_no, valid_rows FROM ledger.processing_jobs WHERE job_id = $1',
      [jobId],
    );
    expect(midJob.rows[0]).toEqual({ last_sheet_no: 2, last_row_no: '2', valid_rows: '6' });

    // Expire lease so Worker 2 legally takes over and resumes from checkpoint pair (2, 2)
    await stack.ledgerPool.query(
      `UPDATE ledger.processing_jobs SET lease_until = now() - interval '1 second' WHERE job_id = $1`,
      [jobId],
    );

    const worker2 = new ProcessImportUseCase(jobRepo, batchWriter, objectReader, parserRegistry, {
      batchSize: 3,
      leaseDurationMs: 120_000,
    });
    const disp2 = await worker2.execute(cmd, {
      workerId: 'tc-resume-worker-2',
      shouldStop: () => false,
    });
    expect(disp2).toBe('ACK');

    const finalJob = await stack.ledgerPool.query<{
      status: string;
      valid_rows: string;
      invalid_rows: string;
    }>('SELECT status, valid_rows, invalid_rows FROM ledger.processing_jobs WHERE job_id = $1', [
      jobId,
    ]);
    const txRes = await stack.ledgerPool.query<{ sheet_no: number; row_no: string }>(
      'SELECT sheet_no, row_no FROM ledger.transactions WHERE job_id = $1 ORDER BY sheet_no, row_no',
      [jobId],
    );

    expect(finalJob.rows[0]).toEqual({ status: 'COMPLETED', valid_rows: '10', invalid_rows: '0' });
    expect(txRes.rows.map((r) => `${r.sheet_no}:${r.row_no}`)).toEqual([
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
  }, 60_000);

  it('AC-3 (#3): zombie worker is rejected by the fencing update before COPY writes any rows', async () => {
    const jobId = randomUUID();
    const cmdId = commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 1);

    await stack.ledgerPool.query(
      `INSERT INTO ledger.processing_jobs
         (job_id, file_name, status, attempt, command_message_id, locked_by, lease_until, last_sheet_no, last_row_no)
       VALUES ($1, 'fencing.csv', 'PROCESSING', 1, $2, 'tc-active-worker', now() + interval '2 minutes', 0, 0)`,
      [jobId, cmdId],
    );

    // Zombie worker ('tc-zombie-worker') attempts to commit a batch -> fencing UPDATE returns 0 rows and rolls back
    await expect(
      batchWriter.writeBatch({
        jobId,
        workerId: 'tc-zombie-worker',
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
            content: 'Zombie row must never commit',
            amount: 100000n,
            type: 'DEPOSIT',
          },
        ],
        errorRows: [],
      }),
    ).rejects.toBeInstanceOf(LeaseLostError);

    const txCount = await stack.ledgerPool.query<{ cnt: string }>(
      'SELECT count(*) AS cnt FROM ledger.transactions WHERE job_id = $1',
      [jobId],
    );
    expect(Number(txCount.rows[0]?.cnt)).toBe(0);
  }, 60_000);

  it('AC-4 (#4) & AC-5 (#5): Idempotency-Key replays original job; duplicate file warns AWAITING_CONFIRMATION and confirm completes a new import', async () => {
    const token = await stack.issueToken('imports:write imports:read');
    const idempotencyKey = randomUUID();
    const csvContent = [
      'date,content,amount,type',
      '21/03/2020 10:20:11,E2E Salary Deposit,+250.000,Deposit',
      '20/03/2020 20:20:11,E2E Atm Withdraw,-50.000,Withdraw',
      '31/02/2020 10:20:11,=SUM(A1:A2),+10.000,Withdraw',
    ].join('\n');

    // 1. Initial upload with Idempotency-Key -> 202 QUEUED
    const mp1 = buildMultipartCsv('e2e-statement.csv', csvContent);
    const res1 = await fetch(`${stack.importBaseUrl}/v1/imports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': idempotencyKey,
        'Content-Type': mp1.contentType,
      },
      body: mp1.body,
    });
    expect(res1.status).toBe(202);
    const body1 = (await res1.json()) as { jobId: string; status: string };
    expect(body1.status).toBe('QUEUED');

    // 2. AC-4 (#4): Replay same Idempotency-Key with identical file -> 200 + Idempotent-Replayed: true
    const mpReplay = buildMultipartCsv('e2e-statement.csv', csvContent);
    const resReplay = await fetch(`${stack.importBaseUrl}/v1/imports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': idempotencyKey,
        'Content-Type': mpReplay.contentType,
      },
      body: mpReplay.body,
    });
    expect(resReplay.status).toBe(200);
    expect(resReplay.headers.get('idempotent-replayed')).toBe('true');
    const bodyReplay = (await resReplay.json()) as { jobId: string };
    expect(bodyReplay.jobId).toBe(body1.jobId);

    // Wait for first import to complete end-to-end across RabbitMQ + Processing + Import event consumer
    const completed1 = await waitForJobStatus(stack.importBaseUrl, token, body1.jobId, [
      'COMPLETED_WITH_ERRORS',
    ]);
    expect(completed1['validRows']).toBe(2);
    expect(completed1['invalidRows']).toBe(1);

    // 3. AC-5 (#5): Upload the same file again (new Idempotency-Key) -> 201 AWAITING_CONFIRMATION
    const mpDup = buildMultipartCsv('e2e-statement-reupload.csv', csvContent);
    const resDup = await fetch(`${stack.importBaseUrl}/v1/imports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': randomUUID(),
        'Content-Type': mpDup.contentType,
      },
      body: mpDup.body,
    });
    expect(resDup.status).toBe(201);
    const bodyDup = (await resDup.json()) as {
      jobId: string;
      status: string;
      duplicateOf: { jobId: string; fileName: string; validRows: number };
    };
    expect(bodyDup.status).toBe('AWAITING_CONFIRMATION');
    expect(bodyDup.jobId).not.toBe(body1.jobId);
    expect(bodyDup.duplicateOf.jobId).toBe(body1.jobId);
    expect(bodyDup.duplicateOf.validRows).toBe(2);

    // 4. Confirm the duplicate -> 202 QUEUED -> completes as a brand-new import
    const resConfirm = await fetch(`${stack.importBaseUrl}/v1/imports/${bodyDup.jobId}/confirm`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(resConfirm.status).toBe(202);
    const completed2 = await waitForJobStatus(stack.importBaseUrl, token, bodyDup.jobId, [
      'COMPLETED_WITH_ERRORS',
    ]);
    expect(completed2['validRows']).toBe(2);
    expect(completed2['invalidRows']).toBe(1);

    // Verify ledger holds distinct positional rows for both job IDs
    const totalTx = await stack.ledgerPool.query<{ cnt: string }>(
      'SELECT count(*) AS cnt FROM ledger.transactions WHERE job_id = ANY($1::uuid[])',
      [[body1.jobId, bodyDup.jobId]],
    );
    expect(Number(totalTx.rows[0]?.cnt)).toBe(4);
  }, 60_000);
});
