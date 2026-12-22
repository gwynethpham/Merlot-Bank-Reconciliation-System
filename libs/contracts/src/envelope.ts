import { z } from 'zod';
import { ENVELOPE_VERSION, RoutingKeySchema, type RoutingKey } from './topology.js';

export interface MessageEnvelope<TPayload = unknown> {
  messageId: string;
  type: RoutingKey;
  version: number;
  correlationId: string;
  causationId: string | null;
  seq: number;
  occurredAt: string;
  payload: TPayload;
}

export const EnvelopeSchema = z.object({
  messageId: z.uuid(),
  type: RoutingKeySchema,
  version: z.number().int().positive().default(ENVELOPE_VERSION),
  correlationId: z.uuid(),
  causationId: z.uuid().nullable(),
  seq: z.number().int().nonnegative(),
  occurredAt: z.iso.datetime(),
  payload: z.unknown(),
});

export function createEnvelopeSchema<TType extends RoutingKey, TPayloadSchema extends z.ZodType>(
  type: TType,
  payloadSchema: TPayloadSchema,
) {
  return z.object({
    messageId: z.uuid(),
    type: z.literal(type),
    version: z.number().int().positive().default(ENVELOPE_VERSION),
    correlationId: z.uuid(),
    causationId: z.uuid().nullable(),
    seq: z.number().int().nonnegative(),
    occurredAt: z.iso.datetime(),
    payload: payloadSchema,
  });
}
