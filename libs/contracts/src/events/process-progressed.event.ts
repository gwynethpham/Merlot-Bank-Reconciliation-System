import { z } from 'zod';
import { createEnvelopeSchema } from '../envelope.js';
import { ROUTING_KEYS } from '../topology.js';

export const ProcessProgressedPayloadSchema = z.object({
  jobId: z.uuid(),
  attempt: z.number().int().positive(),
  lastSheetNo: z.number().int().nonnegative(),
  lastRowNo: z.number().int().nonnegative(),
  validRows: z.number().int().nonnegative(),
  invalidRows: z.number().int().nonnegative(),
});

export type ProcessProgressedPayload = z.infer<typeof ProcessProgressedPayloadSchema>;

export const ProcessProgressedEnvelopeSchema = createEnvelopeSchema(
  ROUTING_KEYS.PROCESS_PROGRESSED,
  ProcessProgressedPayloadSchema,
);

export type ProcessProgressedEnvelope = z.infer<typeof ProcessProgressedEnvelopeSchema>;
