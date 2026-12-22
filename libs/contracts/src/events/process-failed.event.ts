import { z } from 'zod';
import { createEnvelopeSchema } from '../envelope.js';
import { ROUTING_KEYS } from '../topology.js';

export const ProcessFailedPayloadSchema = z.object({
  jobId: z.uuid(),
  attempt: z.number().int().positive(),
  failureReason: z.string().min(1),
  validRows: z.number().int().nonnegative(),
  invalidRows: z.number().int().nonnegative(),
});

export type ProcessFailedPayload = z.infer<typeof ProcessFailedPayloadSchema>;

export const ProcessFailedEnvelopeSchema = createEnvelopeSchema(
  ROUTING_KEYS.PROCESS_FAILED,
  ProcessFailedPayloadSchema,
);

export type ProcessFailedEnvelope = z.infer<typeof ProcessFailedEnvelopeSchema>;
