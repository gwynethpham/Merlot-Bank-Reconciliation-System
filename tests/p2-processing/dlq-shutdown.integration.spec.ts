import {
  ENVELOPE_VERSION,
  EXCHANGES,
  QUEUES,
  ROUTING_KEYS,
  commandMessageId,
  resumeMessageId,
  type ProcessRequestedEnvelope,
} from '@bankrec/contracts';
import { AmqpMessageBusAdapter, OutboxRelay } from '@bankrec/common';
import type { Pool } from 'pg';
import { HandleDlqUseCase } from '../../apps/processing-service/src/application/handle-dlq.use-case.js';
import type {
  BatchWriteInput,
  BatchWriteResult,
  BatchWriterPort,
} from '../../apps/processing-service/src/application/ports/batch-writer.port.js';
import { ProcessImportUseCase } from '../../apps/processing-service/src/application/process-import.use-case.js';
import { ParserRegistry } from '../../apps/processing-service/src/infrastructure/parsers/parser.registry.js';
import { PostgresBatchWriter } from '../../apps/processing-service/src/infrastructure/postgres/batch-writer.js';
import { PostgresProcessingJobRepository } from '../../apps/processing-service/src/infrastructure/postgres/processing-job.repository.js';
import { S3ObjectReader } from '../../apps/processing-service/src/infrastructure/s3/object-reader.js';
import { DlqConsumer } from '../../apps/processing-service/src/interface/consumers/dlq.consumer.js';
import { ProcessCommandConsumer } from '../../apps/processing-service/src/interface/consumers/process-command.consumer.js';
import {
  ShutdownCoordinator,
  type ShutdownFlag,
} from '../../apps/processing-service/src/interface/shutdown.js';
import {
  cleanupJobData,
  createLedgerTestPool,
  getRabbitMqUrl,
  getS3Config,
  newJobId,
  uploadTestObject,
} from './test-helpers.js';

describe('P2-08 DLQ Consumer & Graceful Shutdown (Resume Command, No Nack)', () => {
  let pool: Pool;
  let bus: AmqpMessageBusAdapter;
  let objectReader: S3ObjectReader;
  let jobRepo: PostgresProcessingJobRepository;
  let batchWriter: PostgresBatchWriter;
  let parserRegistry: ParserRegistry;
  const createdJobIds: string[] = [];

  beforeAll(async () => {
    pool = createLedgerTestPool();
    bus = new AmqpMessageBusAdapter({ url: getRabbitMqUrl() });
    await bus.connect();
    await bus.assertTopology();
    objectReader = new S3ObjectReader(getS3Config());
    jobRepo = new PostgresProcessingJobRepository(pool);
    batchWriter = new PostgresBatchWriter(pool);
    parserRegistry = new ParserRegistry();
  });

  afterAll(async () => {
    await cleanupJobData(pool, createdJobIds);
    await bus.close();
    objectReader.destroy();
    await pool.end();
  });

  it('AC-19: dead-letters command after x-delivery-limit=3 and DlqConsumer marks job FAILED (DELIVERY_LIMIT_EXCEEDED)', async () => {
    const jobId = newJobId();
    createdJobIds.push(jobId);

    const envelope: ProcessRequestedEnvelope = {
      messageId: commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 1),
      type: ROUTING_KEYS.PROCESS_REQUESTED,
      version: ENVELOPE_VERSION,
      correlationId: jobId,
      causationId: null,
      seq: 1,
      occurredAt: new Date().toISOString(),
      payload: {
        jobId,
        fileName: 'poison.csv',
        storageKey: `imports/${jobId}/source`,
        attempt: 1,
      },
    };

    let nackCount = 0;
    const poisonConsumerTag = await bus.consume(
      { queue: QUEUES.IMPORT_COMMANDS, prefetch: 1 },
      async (msg) => {
        if (msg.correlationId === jobId) {
          nackCount += 1;
          msg.nack(true);
        } else {
          msg.ack();
        }
      },
    );

    const dlqUseCase = new HandleDlqUseCase(jobRepo);
    const dlqConsumer = new DlqConsumer(bus, dlqUseCase);
    await dlqConsumer.start();

    try {
      await bus.publish({
        exchange: EXCHANGES.COMMANDS,
        routingKey: ROUTING_KEYS.PROCESS_REQUESTED,
        payload: envelope,
        messageId: envelope.messageId,
        correlationId: jobId,
        type: ROUTING_KEYS.PROCESS_REQUESTED,
      });

      // Poll DB until DlqConsumer marks job FAILED with DELIVERY_LIMIT_EXCEEDED.
      const deadline = Date.now() + 15_000;
      let status = '';
      let failureReason: string | null = null;
      while (Date.now() < deadline) {
        const res = await pool.query<{ status: string; failure_reason: string | null }>(
          'SELECT status, failure_reason FROM ledger.processing_jobs WHERE job_id = $1',
          [jobId],
        );
        if (res.rows[0]?.status === 'FAILED') {
          status = res.rows[0].status;
          failureReason = res.rows[0].failure_reason;
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }

      expect(nackCount).toBeGreaterThanOrEqual(3);
      expect(status).toBe('FAILED');
      expect(failureReason).toBe('DELIVERY_LIMIT_EXCEEDED');

      const outbox = await pool.query<{ payload: { payload: { failureReason: string } } }>(
        `SELECT payload FROM ledger.outbox WHERE payload->>'correlationId' = $1 AND routing_key = $2`,
        [jobId, ROUTING_KEYS.PROCESS_FAILED],
      );
      expect(outbox.rows).toHaveLength(1);
      expect(outbox.rows[0]?.payload.payload.failureReason).toBe('DELIVERY_LIMIT_EXCEEDED');

      // R-9: Dead-lettered retry (attempt=2) on a previously FAILED (attempt=1) job also updates & queues failed event.
      const retryDlqEnvelope: ProcessRequestedEnvelope = {
        ...envelope,
        messageId: commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 2),
        payload: { ...envelope.payload, attempt: 2 },
      };
      await dlqUseCase.execute(retryDlqEnvelope);
      const afterRetryJob = await pool.query<{ attempt: number; failure_reason: string }>(
        'SELECT attempt, failure_reason FROM ledger.processing_jobs WHERE job_id = $1',
        [jobId],
      );
      expect(afterRetryJob.rows[0]).toEqual({
        attempt: 2,
        failure_reason: 'DELIVERY_LIMIT_EXCEEDED',
      });
      const outboxAfterRetry = await pool.query<{ id: string }>(
        `SELECT id FROM ledger.outbox WHERE payload->>'correlationId' = $1 AND routing_key = $2`,
        [jobId, ROUTING_KEYS.PROCESS_FAILED],
      );
      expect(outboxAfterRetry.rows).toHaveLength(2);
    } finally {
      await bus.cancelConsumer(poisonConsumerTag);
      await dlqConsumer.stopAccepting();
      await dlqConsumer.waitForInFlight();
    }
  });

  it('AC-20: ShutdownCoordinator + ProcessCommandConsumer on SIGTERM finishes current batch, releases lease, flushes deterministic resume command once, and acks without nack', async () => {
    const jobId = newJobId();
    createdJobIds.push(jobId);
    const storageKey = `imports/${jobId}/source`;

    const csv = [
      'date,content,amount,type',
      '21/03/2020 10:20:01,Row 1,+100.000,Deposit',
      '21/03/2020 10:20:02,Row 2,+100.000,Deposit',
      '21/03/2020 10:20:03,Row 3,+100.000,Deposit',
      '21/03/2020 10:20:04,Row 4,+100.000,Deposit',
      '21/03/2020 10:20:05,Row 5,+100.000,Deposit',
      '21/03/2020 10:20:06,Row 6,+100.000,Deposit',
    ].join('\n');
    await uploadTestObject(storageKey, Buffer.from(csv, 'utf8'));

    // Dedicated AMQP adapter & pool for Worker 1 so ShutdownCoordinator can cleanly close them.
    const worker1Bus = new AmqpMessageBusAdapter({ url: getRabbitMqUrl() });
    await worker1Bus.connect();
    const worker1Pool = createLedgerTestPool();
    const worker1JobRepo = new PostgresProcessingJobRepository(worker1Pool);
    const worker1BaseWriter = new PostgresBatchWriter(worker1Pool);

    const shutdownFlag: ShutdownFlag = { shuttingDown: false };
    let resolveBatch1Committed!: () => void;
    const waitBatch1Committed = new Promise<void>((resolve) => {
      resolveBatch1Committed = resolve;
    });
    let resolveShutdownTriggered!: () => void;
    const waitShutdownTriggered = new Promise<void>((resolve) => {
      resolveShutdownTriggered = resolve;
    });

    let batchesWritten = 0;
    const gatedWriter: BatchWriterPort = {
      writeBatch: async (input: BatchWriteInput): Promise<BatchWriteResult> => {
        const result = await worker1BaseWriter.writeBatch(input);
        batchesWritten += 1;
        if (batchesWritten === 1) {
          resolveBatch1Committed();
          // Pause briefly inside batch 1 completion until ShutdownCoordinator.shutdown('SIGTERM') sets the flag.
          await waitShutdownTriggered;
        }
        return result;
      },
    };

    const worker1UseCase = new ProcessImportUseCase(
      worker1JobRepo,
      gatedWriter,
      objectReader,
      parserRegistry,
      { batchSize: 2, leaseDurationMs: 120_000 },
    );
    const commandConsumer1 = new ProcessCommandConsumer(worker1Bus, worker1UseCase, {
      workerId: 'worker-sigterm-1',
      prefetch: 1,
      shouldStop: () => shutdownFlag.shuttingDown,
    });
    const dlqConsumer1 = new DlqConsumer(worker1Bus, new HandleDlqUseCase(worker1JobRepo));
    const outboxRelay1 = new OutboxRelay({
      schema: 'ledger',
      pool: worker1Pool,
      messageBus: worker1Bus,
      pollIntervalMs: 5000,
    });
    const coordinator = new ShutdownCoordinator({
      commandConsumer: commandConsumer1,
      dlqConsumer: dlqConsumer1,
      outboxRelay: outboxRelay1,
      messageBus: worker1Bus,
      pgPool: worker1Pool,
      shutdownFlag,
    });

    await commandConsumer1.start();

    const cmd: ProcessRequestedEnvelope = {
      messageId: commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 1),
      type: ROUTING_KEYS.PROCESS_REQUESTED,
      version: ENVELOPE_VERSION,
      correlationId: jobId,
      causationId: null,
      seq: 1,
      occurredAt: new Date().toISOString(),
      payload: {
        jobId,
        fileName: 'shutdown.csv',
        storageKey,
        attempt: 1,
      },
    };

    await bus.publish({
      exchange: EXCHANGES.COMMANDS,
      routingKey: ROUTING_KEYS.PROCESS_REQUESTED,
      payload: cmd,
      messageId: cmd.messageId,
      correlationId: jobId,
      type: ROUTING_KEYS.PROCESS_REQUESTED,
    });

    await waitBatch1Committed;
    const shutdownPromise = coordinator.shutdown('SIGTERM');
    expect(shutdownFlag.shuttingDown).toBe(true);
    expect(coordinator.isShuttingDown()).toBe(true);
    resolveShutdownTriggered();
    await shutdownPromise;

    const expectedResumeId = resumeMessageId(jobId, 1, 1, 3);
    const jobMid = await pool.query<{
      locked_by: string | null;
      lease_until: Date | null;
      last_sheet_no: number;
      last_row_no: string;
      status: string;
    }>(
      'SELECT locked_by, lease_until, last_sheet_no, last_row_no, status FROM ledger.processing_jobs WHERE job_id = $1',
      [jobId],
    );
    expect(jobMid.rows[0]).toEqual({
      locked_by: null,
      lease_until: null,
      last_sheet_no: 1,
      last_row_no: '3',
      status: 'PROCESSING',
    });

    const outboxRow = await pool.query<{
      id: string;
      routing_key: string;
      published_at: Date | null;
      payload: ProcessRequestedEnvelope;
    }>(`SELECT id, routing_key, published_at, payload FROM ledger.outbox WHERE id = $1`, [
      expectedResumeId,
    ]);
    expect(outboxRow.rows).toHaveLength(1);
    expect(outboxRow.rows[0]?.routing_key).toBe(ROUTING_KEYS.PROCESS_REQUESTED);
    expect(outboxRow.rows[0]?.payload.payload.resume).toBe(true);
    // Final outbox flush during ShutdownCoordinator.shutdown() already published the resume command!
    expect(outboxRow.rows[0]?.published_at).not.toBeNull();

    // Repeating shutdown at the exact same checkpoint must NOT create a duplicate resume command.
    const workerRepeat = new ProcessImportUseCase(
      jobRepo,
      batchWriter,
      objectReader,
      parserRegistry,
      { batchSize: 2, leaseDurationMs: 120_000 },
    );
    const repeatDisposition = await workerRepeat.execute(outboxRow.rows[0]!.payload, {
      workerId: 'worker-sigterm-repeat',
      shouldStop: () => true,
    });
    expect(repeatDisposition).toBe('ACK');

    const resumeRowsCount = await pool.query<{ cnt: string }>(
      `SELECT count(*) AS cnt FROM ledger.outbox WHERE payload->>'correlationId' = $1 AND routing_key = $2`,
      [jobId, ROUTING_KEYS.PROCESS_REQUESTED],
    );
    expect(Number(resumeRowsCount.rows[0]?.cnt)).toBe(1);

    // Worker 2 consumes the flushed resume command from RabbitMQ import.commands.q and finishes all 6 rows.
    const worker2UseCase = new ProcessImportUseCase(
      jobRepo,
      batchWriter,
      objectReader,
      parserRegistry,
      { batchSize: 2, leaseDurationMs: 120_000 },
    );
    const commandConsumer2 = new ProcessCommandConsumer(bus, worker2UseCase, {
      workerId: 'worker-healthy-2',
      prefetch: 1,
      shouldStop: () => false,
    });
    await commandConsumer2.start();

    try {
      const deadline = Date.now() + 10_000;
      let finalStatus = '';
      while (Date.now() < deadline) {
        const res = await pool.query<{ status: string }>(
          'SELECT status FROM ledger.processing_jobs WHERE job_id = $1',
          [jobId],
        );
        if (res.rows[0]?.status === 'COMPLETED') {
          finalStatus = res.rows[0].status;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(finalStatus).toBe('COMPLETED');
    } finally {
      await commandConsumer2.stopAccepting();
      await commandConsumer2.waitForInFlight();
    }

    const txCount = await pool.query<{ cnt: string }>(
      'SELECT count(*) AS cnt FROM ledger.transactions WHERE job_id = $1',
      [jobId],
    );
    expect(Number(txCount.rows[0]?.cnt)).toBe(6);
  });
});
