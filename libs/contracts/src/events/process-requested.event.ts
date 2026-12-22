import { z } from 'zod';
import { createEnvelopeSchema } from '../envelope.js';
import { ROUTING_KEYS } from '../topology.js';

export const ProcessRequestedPayloadSchema = z.object({
  jobId: z.uuid(),
  fileName: z.string().min(1),
  storageKey: z.string().min(1),
  attempt: z.number().int().positive(),
  resume: z.boolean().optional(),
});

export type ProcessRequestedPayload = z.infer<typeof ProcessRequestedPayloadSchema>;

export const ProcessRequestedEnvelopeSchema = createEnvelopeSchema(
  ROUTING_KEYS.PROCESS_REQUESTED,
  ProcessRequestedPayloadSchema,
);

export type ProcessRequestedEnvelope = z.infer<typeof ProcessRequestedEnvelopeSchema>;
