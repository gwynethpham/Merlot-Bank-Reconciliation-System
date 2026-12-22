import { z } from 'zod';
import { createEnvelopeSchema } from '../envelope.js';
import { ROUTING_KEYS } from '../topology.js';

export const ProcessCompletedPayloadSchema = z.object({
  jobId: z.uuid(),
  attempt: z.number().int().positive(),
  validRows: z.number().int().nonnegative(),
  invalidRows: z.number().int().nonnegative(),
  status: z.enum(['COMPLETED', 'COMPLETED_WITH_ERRORS']),
});

export type ProcessCompletedPayload = z.infer<typeof ProcessCompletedPayloadSchema>;

export const ProcessCompletedEnvelopeSchema = createEnvelopeSchema(
  ROUTING_KEYS.PROCESS_COMPLETED,
  ProcessCompletedPayloadSchema,
);

export type ProcessCompletedEnvelope = z.infer<typeof ProcessCompletedEnvelopeSchema>;
