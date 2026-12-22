import { z } from 'zod';

export const EXCHANGES = {
  COMMANDS: 'import.commands',
  EVENTS: 'import.events',
  DLX: 'import.dlx',
} as const;

export const EXCHANGE_TYPES = {
  [EXCHANGES.COMMANDS]: 'direct',
  [EXCHANGES.EVENTS]: 'topic',
  [EXCHANGES.DLX]: 'direct',
} as const;

export const QUEUES = {
  IMPORT_COMMANDS: 'import.commands.q',
  IMPORT_EVENTS_IMPORT_SERVICE: 'import.events.import-service.q',
  IMPORT_COMMANDS_DLQ: 'import.commands.dlq',
} as const;

export const ROUTING_KEYS = {
  PROCESS_REQUESTED: 'import.process.requested',
  PROCESS_PROGRESSED: 'import.process.progressed',
  PROCESS_COMPLETED: 'import.process.completed',
  PROCESS_FAILED: 'import.process.failed',
} as const;

export const ROUTING_KEY_VALUES = [
  ROUTING_KEYS.PROCESS_REQUESTED,
  ROUTING_KEYS.PROCESS_PROGRESSED,
  ROUTING_KEYS.PROCESS_COMPLETED,
  ROUTING_KEYS.PROCESS_FAILED,
] as const;

export const RoutingKeySchema = z.enum(ROUTING_KEY_VALUES);
export type RoutingKey = z.infer<typeof RoutingKeySchema>;

export const QUEUE_TYPE = 'quorum' as const;
export const DELIVERY_LIMIT = 3 as const;
export const ENVELOPE_VERSION = 1 as const;
