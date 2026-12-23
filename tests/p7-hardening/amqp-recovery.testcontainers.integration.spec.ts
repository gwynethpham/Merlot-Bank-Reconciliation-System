import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { AmqpMessageBusAdapter, type IncomingMessage } from '@bankrec/common';
import { EXCHANGES, QUEUES, ROUTING_KEYS } from '@bankrec/contracts';
import amqp from 'amqplib';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';

const routes = [
  {
    queue: QUEUES.IMPORT_COMMANDS,
    exchange: EXCHANGES.COMMANDS,
    routingKey: ROUTING_KEYS.PROCESS_REQUESTED,
  },
  {
    queue: QUEUES.IMPORT_EVENTS_IMPORT_SERVICE,
    exchange: EXCHANGES.EVENTS,
    routingKey: ROUTING_KEYS.PROCESS_COMPLETED,
  },
  {
    queue: QUEUES.IMPORT_COMMANDS_DLQ,
    exchange: EXCHANGES.DLX,
    routingKey: ROUTING_KEYS.PROCESS_REQUESTED,
  },
] as const;

type Route = (typeof routes)[number];

async function waitFor<T>(
  read: () => T | undefined | Promise<T | undefined>,
  description: string,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) {
      return value;
    }
    await delay(25);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function publish(
  bus: AmqpMessageBusAdapter,
  route: Route,
  messageId = randomUUID(),
): Promise<string> {
  await bus.publish({
    exchange: route.exchange,
    routingKey: route.routingKey,
    payload: { sample: 'recovery' },
    messageId,
    correlationId: messageId,
    type: route.routingKey,
  });
  return messageId;
}

describe('P7-03 AMQP consumer recovery', () => {
  let broker: StartedTestContainer;
  let url: string;
  let bus: AmqpMessageBusAdapter;
  const commandRoute = routes[0];
  const eventRoute = routes[1];

  beforeAll(async () => {
    broker = await new GenericContainer('rabbitmq:4.2-management')
      .withEnvironment({
        RABBITMQ_DEFAULT_USER: 'bankrec',
        RABBITMQ_DEFAULT_PASS: 'recovery-test-password',
      })
      .withExposedPorts(5672)
      .withWaitStrategy(Wait.forLogMessage('Server startup complete'))
      .start();
    url = `amqp://bankrec:recovery-test-password@${broker.getHost()}:${broker.getMappedPort(5672)}`;
  }, 120_000);

  beforeEach(async () => {
    bus = new AmqpMessageBusAdapter({ url, reconnectDelayMs: 500 });
    await bus.connect();
    await bus.assertTopology();
  });

  afterEach(async () => {
    await bus?.close();
  });

  afterAll(async () => {
    await broker?.stop();
  });

  it('AC-3: restores command, event and DLQ subscriptions and keeps cancellation handles after a broker restart', async () => {
    const beforeRestartId = randomUUID();
    const heldId = randomUUID();
    const drainId = randomUUID();
    const receipts: IncomingMessage[] = [];
    const tags = await Promise.all(
      routes.map((route) =>
        bus.consume({ queue: route.queue, prefetch: 1 }, async (msg) => {
          receipts.push(msg);
          if (
            msg.messageId !== heldId &&
            msg.messageId !== drainId &&
            (msg.messageId !== beforeRestartId || msg.redelivered)
          ) {
            msg.ack();
          }
        }),
      ),
    );

    function findReceipt(messageId: string): IncomingMessage | undefined {
      return receipts.find((msg) => msg.messageId === messageId);
    }

    expect(bus.isConnected()).toBe(true);
    await publish(bus, commandRoute, beforeRestartId);
    const stale = await waitFor(() => findReceipt(beforeRestartId), 'the first command delivery');

    const stopped = await broker.exec(['rabbitmqctl', 'stop_app']);
    expect(stopped.exitCode).toBe(0);
    try {
      await waitFor(() => (!bus.isConnected() ? true : undefined), 'readiness to drop');
      expect(() => stale.ack()).not.toThrow();
      expect(() => stale.nack()).not.toThrow();
    } finally {
      const started = await broker.exec(['rabbitmqctl', 'start_app']);
      expect(started.exitCode).toBe(0);
    }
    await waitFor(() => (bus.isConnected() ? true : undefined), 'readiness after broker restart');
    await waitFor(
      () => receipts.find((msg) => msg.messageId === beforeRestartId && msg.redelivered),
      'the broker redelivery',
    );

    const inspector = await amqp.connect(url);
    try {
      const channel = await inspector.createChannel();
      for (const route of routes) {
        const id = await publish(bus, route);
        await waitFor(() => findReceipt(id), `delivery to ${route.queue}`);
        expect((await channel.checkQueue(route.queue)).consumerCount).toBe(1);
      }

      await publish(bus, commandRoute, heldId);
      const held = await waitFor(() => findReceipt(heldId), 'the held command');
      const nextId = await publish(bus, commandRoute);
      await delay(150);
      expect(findReceipt(nextId)).toBeUndefined();
      held.ack();
      await waitFor(() => findReceipt(nextId), 'the command unblocked by prefetch');

      await publish(bus, commandRoute, drainId);
      const draining = await waitFor(() => findReceipt(drainId), 'the command to drain');

      for (const [index, route] of routes.entries()) {
        const tag = tags[index];
        if (!tag) {
          throw new Error(`No cancellation handle for ${route.queue}`);
        }
        await bus.cancelConsumer(tag);
      }
      // On RabbitMQ 4.2 quorum queues, basic.cancel stops new deliveries immediately
      // while consumerCount drops to 0 once the in-flight unacked delivery is settled.
      const afterCancelId = await publish(bus, commandRoute);
      await delay(150);
      expect(findReceipt(afterCancelId)).toBeUndefined();

      draining.ack();
      for (const route of routes) {
        await waitFor(
          async () =>
            (await channel.checkQueue(route.queue)).consumerCount === 0 ? true : undefined,
          `cancellation of ${route.queue}`,
        );
      }
      await bus.close();
      expect((await channel.checkQueue(commandRoute.queue)).messageCount).toBe(1);
    } finally {
      await inspector.close();
    }
  }, 60_000);

  it('AC-3: restores a broker-canceled event subscription while other subscriptions stay active', async () => {
    const seen = new Set<string>();
    const record = async (msg: IncomingMessage): Promise<void> => {
      msg.ack();
      if (msg.messageId) {
        seen.add(msg.messageId);
      }
    };
    await bus.consume({ queue: commandRoute.queue }, record);
    await bus.consume({ queue: eventRoute.queue }, record);

    const inspector = await amqp.connect(url);
    try {
      const channel = await inspector.createChannel();
      await channel.deleteQueue(eventRoute.queue);
      await waitFor(() => (!bus.isConnected() ? true : undefined), 'readiness to drop');
      const commandId = await publish(bus, commandRoute);
      await waitFor(() => (seen.has(commandId) ? true : undefined), 'the unaffected command');

      await waitFor(() => (bus.isConnected() ? true : undefined), 'event subscription recovery');
      const eventId = await publish(bus, eventRoute);
      await waitFor(() => (seen.has(eventId) ? true : undefined), 'the event after recovery');
      expect((await channel.checkQueue(commandRoute.queue)).consumerCount).toBe(1);
      expect((await channel.checkQueue(eventRoute.queue)).consumerCount).toBe(1);
    } finally {
      await inspector.close();
    }
  }, 30_000);
});
