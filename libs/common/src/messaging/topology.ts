import {
  DELIVERY_LIMIT,
  EXCHANGES,
  EXCHANGE_TYPES,
  QUEUES,
  QUEUE_TYPE,
  ROUTING_KEYS,
} from '@bankrec/contracts';
import type { Channel } from 'amqplib';

export const EVENTS_BINDING_PATTERN = 'import.process.*';

/**
 * Maps an outbox routing_key to its target RabbitMQ exchange per docs/instruction.md §4 & P2-07.
 */
export function resolveExchangeForRoutingKey(routingKey: string): string {
  switch (routingKey) {
    case ROUTING_KEYS.PROCESS_REQUESTED:
      return EXCHANGES.COMMANDS;
    case ROUTING_KEYS.PROCESS_PROGRESSED:
    case ROUTING_KEYS.PROCESS_COMPLETED:
    case ROUTING_KEYS.PROCESS_FAILED:
      return EXCHANGES.EVENTS;
    default:
      throw new RangeError(`Unsupported routing key for exchange resolution: ${routingKey}`);
  }
}

/**
 * Declares all RabbitMQ exchanges, quorum queues, and bindings idempotently per docs/instruction.md §4.
 * Identical across every environment; safe to invoke on every service startup.
 */
export async function assertBankRecTopology(channel: Channel): Promise<void> {
  await channel.assertExchange(EXCHANGES.COMMANDS, EXCHANGE_TYPES[EXCHANGES.COMMANDS], {
    durable: true,
  });
  await channel.assertExchange(EXCHANGES.EVENTS, EXCHANGE_TYPES[EXCHANGES.EVENTS], {
    durable: true,
  });
  await channel.assertExchange(EXCHANGES.DLX, EXCHANGE_TYPES[EXCHANGES.DLX], {
    durable: true,
  });

  await channel.assertQueue(QUEUES.IMPORT_COMMANDS_DLQ, {
    durable: true,
    arguments: {
      'x-queue-type': QUEUE_TYPE,
    },
  });
  await channel.bindQueue(
    QUEUES.IMPORT_COMMANDS_DLQ,
    EXCHANGES.DLX,
    ROUTING_KEYS.PROCESS_REQUESTED,
  );

  await channel.assertQueue(QUEUES.IMPORT_COMMANDS, {
    durable: true,
    arguments: {
      'x-queue-type': QUEUE_TYPE,
      'x-delivery-limit': DELIVERY_LIMIT,
      'x-dead-letter-exchange': EXCHANGES.DLX,
      'x-dead-letter-routing-key': ROUTING_KEYS.PROCESS_REQUESTED,
    },
  });
  await channel.bindQueue(
    QUEUES.IMPORT_COMMANDS,
    EXCHANGES.COMMANDS,
    ROUTING_KEYS.PROCESS_REQUESTED,
  );

  await channel.assertQueue(QUEUES.IMPORT_EVENTS_IMPORT_SERVICE, {
    durable: true,
    arguments: {
      'x-queue-type': QUEUE_TYPE,
    },
  });
  await channel.bindQueue(
    QUEUES.IMPORT_EVENTS_IMPORT_SERVICE,
    EXCHANGES.EVENTS,
    EVENTS_BINDING_PATTERN,
  );
}
