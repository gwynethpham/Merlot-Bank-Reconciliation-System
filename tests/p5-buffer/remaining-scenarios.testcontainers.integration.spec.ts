import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { HeadObjectCommand } from '@aws-sdk/client-s3';
import { AmqpMessageBusAdapter, OutboxRelay } from '@bankrec/common';
import {
  ENVELOPE_VERSION,
  EXCHANGES,
  ROUTING_KEYS,
  commandMessageId,
  resumeMessageId,
  type ProcessCompletedEnvelope,
  type ProcessProgressedEnvelope,
} from '@bankrec/contracts';
import { PostgresImportJobRepository } from '../../apps/import-service/src/infrastructure/postgres/import-job.repository.js';
import { S3ObjectStorage } from '../../apps/import-service/src/infrastructure/s3/object-storage.js';
import { ImportReaperJob } from '../../apps/import-service/src/interface/jobs/reaper.js';
import { HandleDlqUseCase } from '../../apps/processing-service/src/application/handle-dlq.use-case.js';
import type {
  BatchWriteInput,
  BatchWriteResult,
  BatchWriterPort,
} from '../../apps/processing-service/src/application/ports/batch-writer.port.js';
import type { ObjectReaderPort } from '../../apps/processing-service/src/application/ports/object-reader.port.js';
import { ProcessImportUseCase } from '../../apps/processing-service/src/application/process-import.use-case.js';
import { ParserRegistry } from '../../apps/processing-service/src/infrastructure/parsers/parser.registry.js';
import { PostgresBatchWriter } from '../../apps/processing-service/src/infrastructure/postgres/batch-writer.js';
import { PostgresProcessingJobRepository } from '../../apps/processing-service/src/infrastructure/postgres/processing-job.repository.js';
import { S3ObjectReader } from '../../apps/processing-service/src/infrastructure/s3/object-reader.js';
import { DlqConsumer } from '../../apps/processing-service/src/interface/consumers/dlq.consumer.js';
import { ProcessCommandConsumer } from '../../apps/processing-service/src/interface/consumers/process-command.consumer.js';
import {
  startTestcontainersStack,
  type TestcontainersStack,
} from '../p4-verification/testcontainers-env.js';

function buildMultipartCsv(
  fileName: string,
  csvContent: string,
): { body: Buffer; contentType: string } {
  const boundary = `----BankRecP5Boundary${randomUUID().replaceAll('-', '')}`;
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

async function pollUntil<T>(
  check: () => Promise<T | null>,
  description: string,
  timeoutMs = 25_000,
  intervalMs = 150,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value !== null) {
      return value;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${description}`);
}

describe('P5-01 Remaining §12 Testcontainers Integration Suite', () => {
  let stack: TestcontainersStack;
  let s3Reader: S3ObjectReader;
  let importStorage: S3ObjectStorage;
  let importJobRepo: PostgresImportJobRepository;
  let processingJobRepo: PostgresProcessingJobRepository;
  let batchWriter: PostgresBatchWriter;
  let parserRegistry: ParserRegistry;
  let processingBus: AmqpMessageBusAdapter;
  let ledgerOutboxRelay: OutboxRelay;
  let dlqConsumer: DlqConsumer;

  beforeAll(async () => {
    stack = await startTestcontainersStack();

    s3Reader = new S3ObjectReader({
      endpoint: stack.s3Endpoint,
      region: stack.s3Region,
      bucket: stack.s3Bucket,
      accessKeyId: stack.s3AccessKey,
      secretAccessKey: stack.s3SecretKey,
      forcePathStyle: true,
    });
    importStorage = new S3ObjectStorage({
      endpoint: stack.s3Endpoint,
      region: stack.s3Region,
      bucket: stack.s3Bucket,
      accessKeyId: stack.s3AccessKey,
      secretAccessKey: stack.s3SecretKey,
      forcePathStyle: true,
    });
    importJobRepo = new PostgresImportJobRepository(stack.importPool);
    processingJobRepo = new PostgresProcessingJobRepository(stack.ledgerPool);
    batchWriter = new PostgresBatchWriter(stack.ledgerPool);
    parserRegistry = new ParserRegistry();

    processingBus = new AmqpMessageBusAdapter({ url: stack.rabbitMqUrl });
    await processingBus.connect();
    await processingBus.assertTopology();

    const dlqUseCase = new HandleDlqUseCase(processingJobRepo);
    dlqConsumer = new DlqConsumer(processingBus, dlqUseCase);
    await dlqConsumer.start();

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
    if (dlqConsumer) {
      await dlqConsumer.stopAccepting().catch(() => undefined);
      await dlqConsumer.waitForInFlight().catch(() => undefined);
    }
    if (processingBus) {
      await processingBus.close().catch(() => undefined);
    }
    if (s3Reader) {
      s3Reader.destroy();
    }
    if (importStorage) {
      importStorage.destroy();
    }
    if (stack) {
      await stack.stop();
    }
  }, 60_000);

  it('AC-1: delivery limit exceeded dead-letters command to DLQ and transitions job to FAILED (DELIVERY_LIMIT_EXCEEDED)', async () => {
    const token = await stack.issueToken('imports:write imports:read');
    const csv = [
      'date,content,amount,type',
      '21/03/2020 10:20:11,DLQ Transient Failure Case,+100.000,Deposit',
    ].join('\n');
    const mp = buildMultipartCsv('dlq-transient.csv', csv);

    const uploadRes = await fetch(`${stack.importBaseUrl}/v1/imports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': randomUUID(),
        'Content-Type': mp.contentType,
      },
      body: mp.body,
    });
    expect(uploadRes.status).toBe(202);
    const { jobId } = (await uploadRes.json()) as { jobId: string };

    const keyRes = await stack.importPool.query<{ storage_key: string }>(
      'SELECT storage_key FROM import.jobs WHERE id = $1',
      [jobId],
    );
    const targetStorageKey = keyRes.rows[0]?.storage_key;
    expect(targetStorageKey).toBeTruthy();

    let transientAttempts = 0;
    const failingReader: ObjectReaderPort = {
      getObjectStream: async (storageKey: string): Promise<Readable> => {
        if (storageKey === targetStorageKey) {
          transientAttempts += 1;
          throw new Error(`SIMULATED_TRANSIENT_S3_OUTAGE_${transientAttempts}`);
        }
        return s3Reader.getObjectStream(storageKey);
      },
    };

    const failingUseCase = new ProcessImportUseCase(
      processingJobRepo,
      batchWriter,
      failingReader,
      parserRegistry,
      { batchSize: 100, leaseDurationMs: 120_000 },
    );
    const failingConsumer = new ProcessCommandConsumer(processingBus, failingUseCase, {
      prefetch: 1,
      workerId: 'p5-dlq-worker',
      shouldStop: () => false,
    });

    await failingConsumer.start();
    try {
      const failedJob = await pollUntil<Record<string, unknown>>(async () => {
        const res = await fetch(`${stack.importBaseUrl}/v1/imports/${jobId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          return null;
        }
        const body = (await res.json()) as Record<string, unknown>;
        return body['status'] === 'FAILED' ? body : null;
      }, `import.jobs ${jobId} to become FAILED via DLQ`);

      expect(transientAttempts).toBeGreaterThanOrEqual(3);
      expect(failedJob['status']).toBe('FAILED');
      expect(failedJob['failureReason']).toBe('DELIVERY_LIMIT_EXCEEDED');

      const ledgerRow = await stack.ledgerPool.query<{
        status: string;
        failure_reason: string | null;
      }>('SELECT status, failure_reason FROM ledger.processing_jobs WHERE job_id = $1', [jobId]);
      expect(ledgerRow.rows[0]).toEqual({
        status: 'FAILED',
        failure_reason: 'DELIVERY_LIMIT_EXCEEDED',
      });
    } finally {
      await failingConsumer.stopAccepting();
      await failingConsumer.waitForInFlight();
    }
  }, 60_000);

  it('AC-2: stale UPLOADING job is reaped as FAILED (UPLOAD_ABORTED) and partial S3 object is deleted', async () => {
    const jobId = randomUUID();
    const storageKey = `imports/${jobId}/source`;
    await stack.uploadS3(storageKey, Buffer.from('partial,abandoned,csv', 'utf8'));

    // Confirm partial object exists in SeaweedFS before reaper runs
    await stack.s3Client.send(
      new HeadObjectCommand({
        Bucket: stack.s3Bucket,
        Key: storageKey,
      }),
    );

    await stack.importPool.query(
      `INSERT INTO import.jobs
         (id, file_name, file_size, checksum, storage_key, status, uploaded_by, attempt, created_at, updated_at)
       VALUES
         ($1, 'abandoned-upload.csv', 0, $2, $3, 'UPLOADING', 'tc-client', 1, now() - interval '5 minutes', now() - interval '5 minutes')`,
      [jobId, '0'.repeat(64), storageKey],
    );

    const reaper = new ImportReaperJob(importJobRepo, importStorage, {
      uploadTimeoutMs: 60_000,
      idempotencyTtlMs: 86_400_000,
      intervalMs: 60_000,
    });
    const sweep = await reaper.runOnce();

    expect(sweep.lockAcquired).toBe(true);
    expect(sweep.reapedUploadingCount).toBe(1);
    expect(sweep.deletedObjectsCount).toBe(1);

    const jobRow = await stack.importPool.query<{
      status: string;
      failure_reason: string | null;
    }>('SELECT status, failure_reason FROM import.jobs WHERE id = $1', [jobId]);
    expect(jobRow.rows[0]).toEqual({
      status: 'FAILED',
      failure_reason: 'UPLOAD_ABORTED',
    });

    await expect(
      stack.s3Client.send(
        new HeadObjectCommand({
          Bucket: stack.s3Bucket,
          Key: storageKey,
        }),
      ),
    ).rejects.toThrow();
  }, 60_000);

  it('AC-3: graceful shutdown commits batch, enqueues deterministic resume command, acks without DLQ, and second worker completes', async () => {
    const token = await stack.issueToken('imports:write imports:read');
    const csv = [
      'date,content,amount,type',
      '21/03/2020 10:00:01,Shutdown Row 1,+10.000,Deposit',
      '21/03/2020 10:00:02,Shutdown Row 2,+20.000,Deposit',
      '21/03/2020 10:00:03,Shutdown Row 3,-5.000,Withdraw',
      '21/03/2020 10:00:04,Shutdown Row 4,+30.000,Deposit',
      '21/03/2020 10:00:05,Shutdown Row 5,-10.000,Withdraw',
      '21/03/2020 10:00:06,Shutdown Row 6,+40.000,Deposit',
    ].join('\n');
    const mp = buildMultipartCsv('graceful-shutdown.csv', csv);

    const uploadRes = await fetch(`${stack.importBaseUrl}/v1/imports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': randomUUID(),
        'Content-Type': mp.contentType,
      },
      body: mp.body,
    });
    expect(uploadRes.status).toBe(202);
    const { jobId } = (await uploadRes.json()) as { jobId: string };

    // Pause ledger outbox relay momentarily so Worker 1 does not immediately re-consume its own resume command
    await ledgerOutboxRelay.stop();

    let stopWorker1 = false;
    let worker1Batches = 0;
    const signalingWriter: BatchWriterPort = {
      writeBatch: async (input: BatchWriteInput): Promise<BatchWriteResult> => {
        const result = await batchWriter.writeBatch(input);
        worker1Batches += 1;
        if (worker1Batches === 1) {
          stopWorker1 = true;
        }
        return result;
      },
    };

    const worker1UseCase = new ProcessImportUseCase(
      processingJobRepo,
      signalingWriter,
      s3Reader,
      parserRegistry,
      { batchSize: 2, leaseDurationMs: 120_000 },
    );
    const worker1Consumer = new ProcessCommandConsumer(processingBus, worker1UseCase, {
      prefetch: 1,
      workerId: 'p5-shutdown-worker-1',
      shouldStop: () => stopWorker1,
    });

    await worker1Consumer.start();
    try {
      // Wait until Worker 1 commits batch 1 (rows 1:2..1:3), releases lease, and writes deterministic resume command
      const expectedResumeId = resumeMessageId(jobId, 1, 1, 3);
      const outboxRow = await pollUntil<{ id: string; routing_key: string }>(async () => {
        const res = await stack.ledgerPool.query<{ id: string; routing_key: string }>(
          'SELECT id, routing_key FROM ledger.outbox WHERE id = $1',
          [expectedResumeId],
        );
        return res.rows[0] ?? null;
      }, `resume command ${expectedResumeId} in ledger.outbox`);
      expect(outboxRow.routing_key).toBe(ROUTING_KEYS.PROCESS_REQUESTED);
    } finally {
      await worker1Consumer.stopAccepting();
      await worker1Consumer.waitForInFlight();
    }

    const midState = await stack.ledgerPool.query<{
      status: string;
      locked_by: string | null;
      last_sheet_no: number;
      last_row_no: string;
      valid_rows: string;
    }>(
      'SELECT status, locked_by, last_sheet_no, last_row_no, valid_rows FROM ledger.processing_jobs WHERE job_id = $1',
      [jobId],
    );
    expect(midState.rows[0]).toEqual({
      status: 'PROCESSING',
      locked_by: null,
      last_sheet_no: 1,
      last_row_no: '3',
      valid_rows: '2',
    });

    // Restart outbox relay and start Worker 2 to consume the resume command and finish the file
    ledgerOutboxRelay.start();

    const worker2UseCase = new ProcessImportUseCase(
      processingJobRepo,
      batchWriter,
      s3Reader,
      parserRegistry,
      { batchSize: 2, leaseDurationMs: 120_000 },
    );
    const worker2Consumer = new ProcessCommandConsumer(processingBus, worker2UseCase, {
      prefetch: 1,
      workerId: 'p5-shutdown-worker-2',
      shouldStop: () => false,
    });
    await worker2Consumer.start();

    try {
      const completed = await pollUntil<Record<string, unknown>>(async () => {
        const res = await fetch(`${stack.importBaseUrl}/v1/imports/${jobId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          return null;
        }
        const body = (await res.json()) as Record<string, unknown>;
        return body['status'] === 'COMPLETED' ? body : null;
      }, `job ${jobId} to finish COMPLETED via Worker 2`);

      expect(completed['validRows']).toBe(6);
      expect(completed['invalidRows']).toBe(0);

      const txRows = await stack.ledgerPool.query<{ sheet_no: number; row_no: string }>(
        'SELECT sheet_no, row_no FROM ledger.transactions WHERE job_id = $1 ORDER BY sheet_no, row_no',
        [jobId],
      );
      expect(txRows.rows.map((r) => `${r.sheet_no}:${r.row_no}`)).toEqual([
        '1:2',
        '1:3',
        '1:4',
        '1:5',
        '1:6',
        '1:7',
      ]);

      // Verify DLQ was never hit for this job
      const finalLedger = await stack.ledgerPool.query<{
        status: string;
        failure_reason: string | null;
      }>('SELECT status, failure_reason FROM ledger.processing_jobs WHERE job_id = $1', [jobId]);
      expect(finalLedger.rows[0]).toEqual({
        status: 'COMPLETED',
        failure_reason: null,
      });
    } finally {
      await worker2Consumer.stopAccepting();
      await worker2Consumer.waitForInFlight();
    }
  }, 60_000);

  it('AC-4: concurrent upload of the exact same file yields one 202 QUEUED and one 201 AWAITING_CONFIRMATION', async () => {
    const token = await stack.issueToken('imports:write imports:read');
    const uniqueTag = randomUUID();
    const csv = [
      'date,content,amount,type',
      `21/03/2020 11:00:00,Concurrent Upload ${uniqueTag},+125.000,Deposit`,
    ].join('\n');

    const mpA = buildMultipartCsv('concurrent-a.csv', csv);
    const mpB = buildMultipartCsv('concurrent-b.csv', csv);

    const [resA, resB] = await Promise.all([
      fetch(`${stack.importBaseUrl}/v1/imports`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': randomUUID(),
          'Content-Type': mpA.contentType,
        },
        body: mpA.body,
      }),
      fetch(`${stack.importBaseUrl}/v1/imports`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': randomUUID(),
          'Content-Type': mpB.contentType,
        },
        body: mpB.body,
      }),
    ]);

    const bodyA = (await resA.json()) as {
      jobId: string;
      status: string;
      duplicateOf?: { jobId: string };
    };
    const bodyB = (await resB.json()) as {
      jobId: string;
      status: string;
      duplicateOf?: { jobId: string };
    };

    const pairs = [
      { statusCode: resA.status, body: bodyA },
      { statusCode: resB.status, body: bodyB },
    ].sort((x, y) => x.statusCode - y.statusCode);

    expect(pairs.map((p) => p.statusCode)).toEqual([201, 202]);
    const dupResponse = pairs[0];
    const queuedResponse = pairs[1];
    expect(dupResponse?.body.status).toBe('AWAITING_CONFIRMATION');
    expect(queuedResponse?.body.status).toBe('QUEUED');
    expect(dupResponse?.body.duplicateOf?.jobId).toBe(queuedResponse?.body.jobId);
  }, 60_000);

  it('AC-5: outbox event published twice is deduplicated by import.inbox PK and applied once', async () => {
    const jobId = randomUUID();
    const checksum = randomUUID().replaceAll('-', '').padEnd(64, 'a');
    await stack.importPool.query(
      `INSERT INTO import.jobs
         (id, file_name, file_size, checksum, storage_key, status, uploaded_by, attempt)
       VALUES
         ($1, 'outbox-double.csv', 128, $2, $3, 'QUEUED', 'tc-client', 1)`,
      [jobId, checksum, `imports/${jobId}/source`],
    );

    const msgId = commandMessageId(jobId, 'completed:1000005', 1);
    const completedEvent: ProcessCompletedEnvelope = {
      messageId: msgId,
      type: ROUTING_KEYS.PROCESS_COMPLETED,
      version: ENVELOPE_VERSION,
      correlationId: jobId,
      causationId: null,
      seq: 1_000_005,
      occurredAt: new Date().toISOString(),
      payload: {
        jobId,
        attempt: 1,
        validRows: 5,
        invalidRows: 0,
        status: 'COMPLETED',
      },
    };

    const publishInput = {
      exchange: EXCHANGES.EVENTS,
      routingKey: ROUTING_KEYS.PROCESS_COMPLETED,
      payload: completedEvent,
      messageId: completedEvent.messageId,
      correlationId: completedEvent.correlationId,
      type: completedEvent.type,
    };

    // Simulate outbox relay crashing after publish before setting published_at -> publishes same event twice
    await processingBus.publish(publishInput);
    await processingBus.publish(publishInput);

    await pollUntil<string>(async () => {
      const res = await stack.importPool.query<{ status: string }>(
        'SELECT status FROM import.jobs WHERE id = $1',
        [jobId],
      );
      return res.rows[0]?.status === 'COMPLETED' ? 'COMPLETED' : null;
    }, `import.jobs ${jobId} to become COMPLETED`);

    // Allow time for the duplicate delivery to be consumed and deduplicated
    await new Promise((resolve) => setTimeout(resolve, 400));

    const inboxCount = await stack.importPool.query<{ cnt: string }>(
      'SELECT count(*) AS cnt FROM import.inbox WHERE message_id = $1',
      [msgId],
    );
    expect(Number(inboxCount.rows[0]?.cnt)).toBe(1);

    const jobState = await stack.importPool.query<{
      status: string;
      valid_rows: string;
      invalid_rows: string;
      last_event_seq: string;
    }>('SELECT status, valid_rows, invalid_rows, last_event_seq FROM import.jobs WHERE id = $1', [
      jobId,
    ]);
    expect(jobState.rows[0]).toEqual({
      status: 'COMPLETED',
      valid_rows: '5',
      invalid_rows: '0',
      last_event_seq: '1000005',
    });
  }, 60_000);

  it('AC-6: late / out-of-order event with lower seq is ignored without overwriting newer job state', async () => {
    const jobId = randomUUID();
    const checksum = randomUUID().replaceAll('-', '').padEnd(64, 'b');
    await stack.importPool.query(
      `INSERT INTO import.jobs
         (id, file_name, file_size, checksum, storage_key, status, uploaded_by, attempt)
       VALUES
         ($1, 'out-of-order.csv', 256, $2, $3, 'QUEUED', 'tc-client', 1)`,
      [jobId, checksum, `imports/${jobId}/source`],
    );

    // 1. Newer terminal COMPLETED event arrives first (seq = 1_000_010)
    const completedMsgId = commandMessageId(jobId, 'completed:1000010', 1);
    const completedEvent: ProcessCompletedEnvelope = {
      messageId: completedMsgId,
      type: ROUTING_KEYS.PROCESS_COMPLETED,
      version: ENVELOPE_VERSION,
      correlationId: jobId,
      causationId: null,
      seq: 1_000_010,
      occurredAt: new Date().toISOString(),
      payload: {
        jobId,
        attempt: 1,
        validRows: 10,
        invalidRows: 0,
        status: 'COMPLETED',
      },
    };
    await processingBus.publish({
      exchange: EXCHANGES.EVENTS,
      routingKey: ROUTING_KEYS.PROCESS_COMPLETED,
      payload: completedEvent,
      messageId: completedEvent.messageId,
      correlationId: completedEvent.correlationId,
      type: completedEvent.type,
    });

    await pollUntil<string>(async () => {
      const res = await stack.importPool.query<{ status: string }>(
        'SELECT status FROM import.jobs WHERE id = $1',
        [jobId],
      );
      return res.rows[0]?.status === 'COMPLETED' ? 'COMPLETED' : null;
    }, `import.jobs ${jobId} to reach COMPLETED at seq 1000010`);

    // 2. Late progress event with a NEW messageId and LOWER seq arrives afterward (seq = 1_000_002)
    const staleMsgId = commandMessageId(jobId, 'progressed:1000002', 1);
    const staleProgressEvent: ProcessProgressedEnvelope = {
      messageId: staleMsgId,
      type: ROUTING_KEYS.PROCESS_PROGRESSED,
      version: ENVELOPE_VERSION,
      correlationId: jobId,
      causationId: null,
      seq: 1_000_002,
      occurredAt: new Date().toISOString(),
      payload: {
        jobId,
        attempt: 1,
        lastSheetNo: 1,
        lastRowNo: 3,
        validRows: 2,
        invalidRows: 0,
      },
    };
    await processingBus.publish({
      exchange: EXCHANGES.EVENTS,
      routingKey: ROUTING_KEYS.PROCESS_PROGRESSED,
      payload: staleProgressEvent,
      messageId: staleProgressEvent.messageId,
      correlationId: staleProgressEvent.correlationId,
      type: staleProgressEvent.type,
    });

    // Wait until ImportEventsConsumer has consumed and recorded staleMsgId in import.inbox
    await pollUntil<boolean>(async () => {
      const res = await stack.importPool.query<{ message_id: string }>(
        'SELECT message_id FROM import.inbox WHERE message_id = $1',
        [staleMsgId],
      );
      return res.rows.length === 1 ? true : null;
    }, `stale event ${staleMsgId} to be consumed into import.inbox`);

    // Job must still reflect the newer COMPLETED state and seq, unaffected by the stale progress event
    const finalState = await stack.importPool.query<{
      status: string;
      valid_rows: string;
      invalid_rows: string;
      last_event_seq: string;
    }>('SELECT status, valid_rows, invalid_rows, last_event_seq FROM import.jobs WHERE id = $1', [
      jobId,
    ]);
    expect(finalState.rows[0]).toEqual({
      status: 'COMPLETED',
      valid_rows: '10',
      invalid_rows: '0',
      last_event_seq: '1000010',
    });
  }, 60_000);
});
