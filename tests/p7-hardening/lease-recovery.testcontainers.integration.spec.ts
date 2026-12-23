import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  AmqpMessageBusAdapter,
  OutboxRelay,
  type ConsumeOptions,
  type IncomingMessage,
  type MessageHandler,
} from '@bankrec/common';
import {
  ENVELOPE_VERSION,
  EXCHANGES,
  ROUTING_KEYS,
  commandMessageId,
  resumeMessageId,
  type ProcessRequestedEnvelope,
} from '@bankrec/contracts';
import { ProcessImportUseCase } from '../../apps/processing-service/src/application/process-import.use-case.js';
import { buildMultiSheetXlsxBuffer } from '../../apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.fixture.js';
import { ParserRegistry } from '../../apps/processing-service/src/infrastructure/parsers/parser.registry.js';
import { PostgresBatchWriter } from '../../apps/processing-service/src/infrastructure/postgres/batch-writer.js';
import { PostgresProcessingJobRepository } from '../../apps/processing-service/src/infrastructure/postgres/processing-job.repository.js';
import {
  S3ObjectReader,
  type S3ObjectReaderConfig,
} from '../../apps/processing-service/src/infrastructure/s3/object-reader.js';
import { ProcessCommandConsumer } from '../../apps/processing-service/src/interface/consumers/process-command.consumer.js';
import { LeaseRecovery } from '../../apps/processing-service/src/interface/lease-recovery.js';
import {
  startTestcontainersStack,
  type TestcontainersStack,
} from '../p4-verification/testcontainers-env.js';

class ObservedBus extends AmqpMessageBusAdapter {
  readonly acknowledged: Pick<IncomingMessage, 'messageId' | 'redelivered'>[] = [];
  readonly rejected: (string | undefined)[] = [];

  override consume(options: ConsumeOptions, handler: MessageHandler): Promise<string> {
    return super.consume(options, async (delivery) => {
      await handler({
        ...delivery,
        ack: () => {
          delivery.ack();
          this.acknowledged.push({
            messageId: delivery.messageId,
            redelivered: delivery.redelivered,
          });
        },
        nack: (requeue) => {
          delivery.nack(requeue);
          this.rejected.push(delivery.messageId);
        },
      });
    });
  }
}

async function until<T>(description: string, read: () => Promise<T | false>): Promise<T> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== false) {
      return value;
    }
    await delay(30);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

function waitForChildMessage(child: ChildProcess, expected: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error(`Child did not report ${expected}`)), 15_000);
    const onMessage = (message: unknown): void => {
      if (message === expected) {
        finish();
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      finish(new Error(`Child exited before ${expected}: ${code ?? signal}`));
    };
    const finish = (error?: Error): void => {
      clearTimeout(timeout);
      child.off('message', onMessage);
      child.off('exit', onExit);
      child.off('error', finish);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
    child.on('message', onMessage);
    child.once('exit', onExit);
    child.once('error', finish);
  });
}

async function publish(
  bus: AmqpMessageBusAdapter,
  command: ProcessRequestedEnvelope,
): Promise<void> {
  await bus.publish({
    exchange: EXCHANGES.COMMANDS,
    routingKey: ROUTING_KEYS.PROCESS_REQUESTED,
    payload: command,
    messageId: command.messageId,
    correlationId: command.correlationId,
    type: command.type,
  });
}

describe('Phase 7 lease recovery (Testcontainers)', () => {
  let stack: TestcontainersStack;
  let publisher: AmqpMessageBusAdapter;
  let repository: PostgresProcessingJobRepository;

  beforeAll(async () => {
    stack = await startTestcontainersStack();
    publisher = new AmqpMessageBusAdapter({ url: stack.rabbitMqUrl });
    await publisher.assertTopology();
    repository = new PostgresProcessingJobRepository(stack.ledgerPool);
  }, 180_000);

  afterAll(async () => {
    await publisher?.close();
    await stack?.stop();
  }, 60_000);

  function storageConfig(): S3ObjectReaderConfig {
    return {
      endpoint: stack.s3Endpoint,
      region: stack.s3Region,
      bucket: stack.s3Bucket,
      accessKeyId: stack.s3AccessKey,
      secretAccessKey: stack.s3SecretKey,
      forcePathStyle: true,
    };
  }

  async function workbookCommand(): Promise<ProcessRequestedEnvelope> {
    const jobId = randomUUID();
    const storageKey = `imports/${jobId}/source`;
    await stack.uploadS3(storageKey, await buildMultiSheetXlsxBuffer(5));
    return {
      messageId: commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 1),
      version: ENVELOPE_VERSION,
      type: ROUTING_KEYS.PROCESS_REQUESTED,
      correlationId: jobId,
      causationId: null,
      seq: 1,
      occurredAt: new Date().toISOString(),
      payload: { jobId, storageKey, attempt: 1, fileName: 'lease.xlsx' },
    };
  }

  function worker(
    shouldStop: () => boolean,
    options?: { leaseDurationMs: number; beforeRead: () => Promise<void> },
  ) {
    const bus = new ObservedBus({ url: stack.rabbitMqUrl });
    const reader = new S3ObjectReader(storageConfig());
    const useCase = new ProcessImportUseCase(
      repository,
      new PostgresBatchWriter(stack.ledgerPool),
      {
        async getObjectStream(key) {
          await options?.beforeRead();
          return reader.getObjectStream(key);
        },
      },
      new ParserRegistry(),
      { batchSize: 3, leaseDurationMs: options?.leaseDurationMs ?? 30_000 },
    );
    const consumer = new ProcessCommandConsumer(bus, useCase, {
      workerId: 'test-worker',
      prefetch: 1,
      shouldStop,
    });
    return {
      bus,
      consumer,
      async close() {
        await consumer.stopAccepting();
        await consumer.waitForInFlight();
        await bus.close();
        reader.destroy();
      },
    };
  }

  function outboxRelay(): OutboxRelay {
    return new OutboxRelay({ schema: 'ledger', pool: stack.ledgerPool, messageBus: publisher });
  }

  async function waitForComplete(jobId: string): Promise<void> {
    await until('processing completion', async () => {
      const { rows } = await stack.ledgerPool.query<{ status: string }>(
        'SELECT status FROM ledger.processing_jobs WHERE job_id = $1',
        [jobId],
      );
      return rows[0]?.status === 'COMPLETED';
    });
  }

  async function positions(jobId: string): Promise<string[]> {
    const { rows } = await stack.ledgerPool.query<{ position: string }>(
      `SELECT sheet_no || ':' || row_no AS position
         FROM ledger.transactions WHERE job_id = $1 ORDER BY sheet_no, row_no`,
      [jobId],
    );
    return rows.map((row) => row.position);
  }

  it('AC-1 P7-01 recovers through the outbox after an actual crash and early redelivery', async () => {
    const command = await workbookCommand();
    const { jobId } = command.payload;
    const leaseDurationMs = 5000;
    const recovery = new LeaseRecovery(repository, {
      intervalMs: 100,
      minimumRepublishMs: leaseDurationMs,
      batchSize: 20,
    });
    const relay = outboxRelay();
    const follower = worker(() => false);
    const child = fork(fileURLToPath(new URL('./lease-crash-worker.mjs', import.meta.url)), {
      execArgv: [],
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      env: {
        ...process.env,
        LEASE_CRASH_TEST_CONFIG: JSON.stringify({
          database: {
            host: stack.postgresHost,
            port: stack.postgresPort,
            database: stack.postgresDb,
            user: stack.ledgerDbUser,
            password: stack.ledgerDbPassword,
          },
          storage: storageConfig(),
          broker: stack.rabbitMqUrl,
          leaseDurationMs,
        }),
      },
    });
    try {
      await waitForChildMessage(child, 'worker ready');
      const checkpoint = waitForChildMessage(child, 'checkpoint committed');
      await Promise.all([publish(publisher, command), checkpoint]);

      await follower.consumer.start();
      child.kill('SIGKILL');
      await until('early duplicate ACK', async () =>
        follower.bus.acknowledged.some(
          (item) => item.messageId === command.messageId && item.redelivered,
        ),
      );
      const { rows } = await stack.ledgerPool.query<{ still_held: boolean; status: string }>(
        'SELECT lease_until > now() AS still_held, status FROM ledger.processing_jobs WHERE job_id = $1',
        [jobId],
      );
      expect(rows[0]).toEqual({ status: 'PROCESSING', still_held: true });
      expect(await positions(jobId)).toEqual(['1:2', '1:3', '1:4', '1:5', '1:6', '2:2']);

      recovery.start();
      relay.start();
      await waitForComplete(jobId);
      expect(await positions(jobId)).toEqual([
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
      const result = await stack.ledgerPool.query<{ valid_rows: string; invalid_rows: string }>(
        'SELECT valid_rows, invalid_rows FROM ledger.processing_jobs WHERE job_id = $1',
        [jobId],
      );
      expect(result.rows[0]).toEqual({ valid_rows: '10', invalid_rows: '0' });
      const expectedResumeId = resumeMessageId(jobId, 1, 2, 2);
      await until('resume ACK', async () =>
        follower.bus.acknowledged.some((item) => item.messageId === expectedResumeId),
      );
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
      }
      await recovery.stop();
      await relay.stop();
      await follower.close();
    }
  }, 45_000);

  it('AC-1 preserves the lease of a live worker during a long source read', async () => {
    const command = await workbookCommand();
    const { jobId } = command.payload;
    let finishReading: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => {
      finishReading = resolve;
    });
    const live = worker(() => false, { leaseDurationMs: 1200, beforeRead: () => promise });
    const activeLease = async () => {
      const { rows } = await stack.ledgerPool.query<{
        lease_until: Date;
        locked_by: string;
        current: boolean;
      }>(
        'SELECT lease_until, locked_by, lease_until > now() AS current FROM ledger.processing_jobs WHERE job_id = $1 AND locked_by IS NOT NULL',
        [jobId],
      );
      return rows[0] ?? false;
    };
    try {
      await live.consumer.start();
      await publish(publisher, command);
      const initial = await until('live worker to acquire its lease', activeLease);
      await delay(Math.max(1, initial.lease_until.getTime() - Date.now() + 50));
      expect(await repository.recoverAbandonedJobs(null, 20, 60_000)).toMatchObject({
        enqueued: 0,
      });
      const renewed = await activeLease();
      expect(renewed).toMatchObject({ locked_by: initial.locked_by, current: true });
      finishReading();
      await waitForComplete(jobId);
      expect(await positions(jobId)).toHaveLength(10);
    } finally {
      finishReading();
      await live.close();
    }
  }, 45_000);

  it('AC-2 P7-02 republishes the same already-published resume ID after two shutdowns', async () => {
    const command = await workbookCommand();
    const { jobId } = command.payload;
    const resumeId = resumeMessageId(jobId, 1, 0, 0);
    const relay = outboxRelay();
    const first = worker(() => true);
    const second = worker(() => true);
    const healthy = worker(() => false);
    const resumeRow = async () =>
      (
        await stack.ledgerPool.query<{ published_at: Date | null }>(
          'SELECT published_at FROM ledger.outbox WHERE id = $1',
          [resumeId],
        )
      ).rows[0];
    try {
      await first.consumer.start();
      await publish(publisher, command);
      await until('first shutdown ACK', async () =>
        first.bus.acknowledged.some((item) => item.messageId === command.messageId),
      );
      expect(await resumeRow()).toEqual({ published_at: null });
      await first.consumer.stopAccepting();
      await relay.pollOnce();
      expect((await resumeRow())?.published_at).toBeInstanceOf(Date);
      expect(await repository.recoverAbandonedJobs(null, 20, 60_000)).toMatchObject({
        enqueued: 0,
      });

      await second.consumer.start();
      await until('second shutdown ACK', async () =>
        second.bus.acknowledged.some((item) => item.messageId === resumeId),
      );
      expect(await resumeRow()).toEqual({ published_at: null });
      expect(first.bus.rejected).toEqual([]);
      expect(second.bus.rejected).toEqual([]);
      const lease = await stack.ledgerPool.query<{
        locked_by: string | null;
        lease_until: Date | null;
      }>('SELECT locked_by, lease_until FROM ledger.processing_jobs WHERE job_id = $1', [jobId]);
      expect(lease.rows[0]).toEqual({ locked_by: null, lease_until: null });

      await second.consumer.stopAccepting();
      await healthy.consumer.start();
      await relay.pollOnce();
      await waitForComplete(jobId);
      expect(await positions(jobId)).toHaveLength(10);
    } finally {
      await Promise.all([first.close(), second.close(), healthy.close()]);
    }
  }, 45_000);
});
