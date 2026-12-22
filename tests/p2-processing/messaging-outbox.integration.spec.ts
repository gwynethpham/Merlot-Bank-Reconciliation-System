import { randomUUID } from 'node:crypto';
import {
  DELIVERY_LIMIT,
  ENVELOPE_VERSION,
  EXCHANGES,
  QUEUES,
  ROUTING_KEYS,
} from '@bankrec/contracts';
import {
  AmqpMessageBusAdapter,
  OutboxRelay,
  type IncomingMessage,
  type MessageBus,
  type PublishMessageInput,
} from '@bankrec/common';
import type { Pool, PoolClient } from 'pg';
import {
  cleanupJobData,
  createLedgerTestPool,
  getRabbitMqMgmtConfig,
  getRabbitMqUrl,
  newJobId,
} from './test-helpers.js';

interface RabbitMqQueueInfo {
  readonly name: string;
  readonly type: string;
  readonly arguments: Record<string, unknown>;
}

async function fetchQueueInfo(queueName: string): Promise<RabbitMqQueueInfo> {
  const { url, authHeader } = getRabbitMqMgmtConfig();
  const res = await fetch(`${url}/api/queues/%2F/${encodeURIComponent(queueName)}`, {
    headers: { Authorization: authHeader },
  });
  expect(res.status).toBe(200);
  return (await res.json()) as RabbitMqQueueInfo;
}

describe('P2-04 & P2-07 RabbitMQ MessageBus Topology & Shared OutboxRelay', () => {
  let pool: Pool;
  let bus: AmqpMessageBusAdapter;
  const createdJobIds: string[] = [];

  beforeAll(async () => {
    pool = createLedgerTestPool();
    bus = new AmqpMessageBusAdapter({ url: getRabbitMqUrl() });
    await bus.connect();
  });

  afterAll(async () => {
    await cleanupJobData(pool, createdJobIds);
    await bus.close();
    await pool.end();
  });

  it('AC-10: declares idempotent RabbitMQ topology twice with quorum queues and x-delivery-limit = 3', async () => {
    await bus.assertTopology();
    await bus.assertTopology();

    const commandsQueue = await fetchQueueInfo(QUEUES.IMPORT_COMMANDS);
    const eventsQueue = await fetchQueueInfo(QUEUES.IMPORT_EVENTS_IMPORT_SERVICE);
    const dlqQueue = await fetchQueueInfo(QUEUES.IMPORT_COMMANDS_DLQ);

    expect(commandsQueue.type).toBe('quorum');
    expect(commandsQueue.arguments['x-delivery-limit']).toBe(DELIVERY_LIMIT);
    expect(commandsQueue.arguments['x-dead-letter-exchange']).toBe(EXCHANGES.DLX);
    expect(commandsQueue.arguments['x-dead-letter-routing-key']).toBe(
      ROUTING_KEYS.PROCESS_REQUESTED,
    );
    expect(eventsQueue.type).toBe('quorum');
    expect(dlqQueue.type).toBe('quorum');
  });

  it('AC-11: publishes persistent confirmed messages to import.commands with AMQP properties and enforces prefetch=1 manual ack', async () => {
    await bus.assertTopology();
    const msgId1 = randomUUID();
    const msgId2 = randomUUID();
    const correlationId1 = randomUUID();
    const correlationId2 = randomUUID();

    const makeCmd = (messageId: string, correlationId: string) => ({
      messageId,
      type: ROUTING_KEYS.PROCESS_REQUESTED,
      version: ENVELOPE_VERSION,
      correlationId,
      causationId: null,
      seq: 1,
      occurredAt: new Date().toISOString(),
      payload: {
        jobId: correlationId,
        fileName: 'test.csv',
        storageKey: `imports/${correlationId}/source`,
        attempt: 1,
      },
    });

    const deliveredIds: string[] = [];
    let resolveFirst!: (msg: IncomingMessage) => void;
    const waitFirst = new Promise<IncomingMessage>((resolve) => {
      resolveFirst = resolve;
    });
    let resolveSecond!: (msg: IncomingMessage) => void;
    const waitSecond = new Promise<IncomingMessage>((resolve) => {
      resolveSecond = resolve;
    });

    const tag = await bus.consume({ queue: QUEUES.IMPORT_COMMANDS, prefetch: 1 }, async (msg) => {
      if (msg.messageId === msgId1) {
        deliveredIds.push(msg.messageId);
        resolveFirst(msg);
        // Hold unacked until test verifies prefetch=1 blocks msgId2.
        return;
      }
      if (msg.messageId === msgId2) {
        deliveredIds.push(msg.messageId);
        msg.ack();
        resolveSecond(msg);
        return;
      }
      msg.ack();
    });

    try {
      await bus.publish({
        exchange: EXCHANGES.COMMANDS,
        routingKey: ROUTING_KEYS.PROCESS_REQUESTED,
        payload: makeCmd(msgId1, correlationId1),
        messageId: msgId1,
        correlationId: correlationId1,
        type: ROUTING_KEYS.PROCESS_REQUESTED,
      });
      await bus.publish({
        exchange: EXCHANGES.COMMANDS,
        routingKey: ROUTING_KEYS.PROCESS_REQUESTED,
        payload: makeCmd(msgId2, correlationId2),
        messageId: msgId2,
        correlationId: correlationId2,
        type: ROUTING_KEYS.PROCESS_REQUESTED,
      });

      const first = await waitFirst;
      expect(first.deliveryMode).toBe(2);
      expect(first.messageId).toBe(msgId1);
      expect(first.correlationId).toBe(correlationId1);
      expect(first.type).toBe(ROUTING_KEYS.PROCESS_REQUESTED);

      // While first message is unacked, prefetch=1 must hold back msgId2.
      await new Promise((r) => setTimeout(r, 150));
      expect(deliveredIds).toEqual([msgId1]);

      // Manual ack releases prefetch slot so msgId2 is delivered immediately.
      first.ack();
      const second = await waitSecond;
      expect(second.messageId).toBe(msgId2);
      expect(deliveredIds).toEqual([msgId1, msgId2]);
    } finally {
      await bus.cancelConsumer(tag);
    }
  });

  it('AC-18: concurrent OutboxRelay instances never publish the same row twice and crash before update republishes same messageId', async () => {
    const jobId = newJobId();
    createdJobIds.push(jobId);

    const publishedMessages: PublishMessageInput[] = [];
    const recordingBus: MessageBus = {
      connect: async () => undefined,
      assertTopology: async () => undefined,
      publish: async (msg) => {
        // Introduce small async delay so two concurrent relays contend on SKIP LOCKED.
        await new Promise((r) => setTimeout(r, 40));
        publishedMessages.push(msg);
      },
      consume: async () => 'tag',
      cancelConsumer: async () => undefined,
      close: async () => undefined,
      isConnected: () => true,
    };

    const rowIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (let i = 0; i < rowIds.length; i += 1) {
      const routingKey =
        i % 2 === 0 ? ROUTING_KEYS.PROCESS_REQUESTED : ROUTING_KEYS.PROCESS_COMPLETED;
      await pool.query(
        `INSERT INTO ledger.outbox (id, routing_key, payload)
         VALUES ($1, $2, $3::jsonb)`,
        [
          rowIds[i],
          routingKey,
          JSON.stringify({ messageId: rowIds[i], correlationId: jobId, type: routingKey }),
        ],
      );
    }

    const relayA = new OutboxRelay({
      schema: 'ledger',
      pool,
      messageBus: recordingBus,
      batchSize: 2,
    });
    const relayB = new OutboxRelay({
      schema: 'ledger',
      pool,
      messageBus: recordingBus,
      batchSize: 2,
    });

    const [countA, countB] = await Promise.all([relayA.pollOnce(), relayB.pollOnce()]);
    expect(countA + countB).toBe(4);

    const publishedIds = publishedMessages.map((m) => m.messageId);
    expect(new Set(publishedIds).size).toBe(4);
    expect(
      publishedMessages
        .filter((m) => m.routingKey === ROUTING_KEYS.PROCESS_REQUESTED)
        .every((m) => m.exchange === EXCHANGES.COMMANDS),
    ).toBe(true);
    expect(
      publishedMessages
        .filter((m) => m.routingKey === ROUTING_KEYS.PROCESS_COMPLETED)
        .every((m) => m.exchange === EXCHANGES.EVENTS),
    ).toBe(true);

    // Simulate crash AFTER publish succeeded but BEFORE UPDATE published_at commits.
    const crashRowId = randomUUID();
    await pool.query(
      `INSERT INTO ledger.outbox (id, routing_key, payload)
       VALUES ($1, $2, $3::jsonb)`,
      [
        crashRowId,
        ROUTING_KEYS.PROCESS_FAILED,
        JSON.stringify({ messageId: crashRowId, correlationId: jobId }),
      ],
    );

    const crashPublishedIds: string[] = [];
    const crashBus: MessageBus = {
      ...recordingBus,
      publish: async (msg) => {
        crashPublishedIds.push(msg.messageId);
      },
    };

    const crashingPool = {
      connect: async (): Promise<PoolClient> => {
        const realClient = await pool.connect();
        const origQuery = realClient.query.bind(realClient);
        const proxyClient = Object.create(realClient) as PoolClient;
        proxyClient.query = ((sql: unknown, params?: unknown) => {
          if (typeof sql === 'string' && sql.includes('UPDATE ledger.outbox')) {
            return Promise.reject(new Error('Simulated DB crash before published_at commit'));
          }
          return origQuery(sql as string, params as unknown[]);
        }) as PoolClient['query'];
        proxyClient.release = () => realClient.release();
        return proxyClient;
      },
    } as Pool;

    const crashingRelay = new OutboxRelay({
      schema: 'ledger',
      pool: crashingPool,
      messageBus: crashBus,
      batchSize: 10,
    });

    await expect(crashingRelay.pollOnce()).rejects.toThrow(
      'Simulated DB crash before published_at commit',
    );
    expect(crashPublishedIds).toEqual([crashRowId]);

    // Because UPDATE rolled back, published_at is still NULL; next poll republishes the exact same messageId.
    const healthyRelay = new OutboxRelay({
      schema: 'ledger',
      pool,
      messageBus: crashBus,
      batchSize: 10,
    });
    const recoveredCount = await healthyRelay.pollOnce();
    expect(recoveredCount).toBe(1);
    expect(crashPublishedIds).toEqual([crashRowId, crashRowId]);

    // R-2: Mid-batch publish error on row 2 followed by DB UPDATE failure must still ROLLBACK cleanly.
    const r2Row1 = randomUUID();
    const r2Row2 = randomUUID();
    for (const id of [r2Row1, r2Row2]) {
      await pool.query(
        `INSERT INTO ledger.outbox (id, routing_key, payload)
         VALUES ($1, $2, $3::jsonb)`,
        [
          id,
          ROUTING_KEYS.PROCESS_COMPLETED,
          JSON.stringify({ messageId: id, correlationId: jobId }),
        ],
      );
    }

    let publishCalls = 0;
    const midBatchFailBus: MessageBus = {
      ...recordingBus,
      publish: async () => {
        publishCalls += 1;
        if (publishCalls === 2) {
          throw new Error('Broker disconnect on row 2');
        }
      },
    };

    let rollbackCalled = false;
    let capturedClient: PoolClient | null = null;
    const midBatchCrashPool = {
      connect: async (): Promise<PoolClient> => {
        const realClient = await pool.connect();
        capturedClient = realClient;
        const origQuery = realClient.query.bind(realClient);
        const proxyClient = Object.create(realClient) as PoolClient;
        proxyClient.query = ((sql: unknown, params?: unknown) => {
          if (typeof sql === 'string' && sql.includes('UPDATE ledger.outbox')) {
            return Promise.reject(new Error('DB UPDATE failed after partial publish'));
          }
          if (typeof sql === 'string' && sql.trim() === 'ROLLBACK') {
            rollbackCalled = true;
          }
          return origQuery(sql as string, params as unknown[]);
        }) as PoolClient['query'];
        proxyClient.release = () => realClient.release();
        return proxyClient;
      },
    } as Pool;

    const r2Relay = new OutboxRelay({
      schema: 'ledger',
      pool: midBatchCrashPool,
      messageBus: midBatchFailBus,
      batchSize: 10,
    });
    await expect(r2Relay.pollOnce()).rejects.toThrow('DB UPDATE failed after partial publish');
    expect(rollbackCalled).toBe(true);
    expect(capturedClient).not.toBeNull();
    // Verify pool is healthy and no aborted transaction was leaked back into pool.
    const healthCheck = await pool.query<{ ok: number }>('SELECT 1 AS ok');
    expect(healthCheck.rows[0]?.ok).toBe(1);
  });
});
