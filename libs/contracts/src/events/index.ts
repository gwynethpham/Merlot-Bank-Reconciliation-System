import { z } from 'zod';
import {
  ProcessCompletedEnvelopeSchema,
  type ProcessCompletedEnvelope,
  type ProcessCompletedPayload,
  ProcessCompletedPayloadSchema,
} from './process-completed.event.js';
import {
  ProcessFailedEnvelopeSchema,
  type ProcessFailedEnvelope,
  type ProcessFailedPayload,
  ProcessFailedPayloadSchema,
} from './process-failed.event.js';
import {
  ProcessProgressedEnvelopeSchema,
  type ProcessProgressedEnvelope,
  type ProcessProgressedPayload,
  ProcessProgressedPayloadSchema,
} from './process-progressed.event.js';
import {
  ProcessRequestedEnvelopeSchema,
  type ProcessRequestedEnvelope,
  type ProcessRequestedPayload,
  ProcessRequestedPayloadSchema,
} from './process-requested.event.js';

export {
  ProcessRequestedPayloadSchema,
  ProcessRequestedEnvelopeSchema,
  ProcessProgressedPayloadSchema,
  ProcessProgressedEnvelopeSchema,
  ProcessCompletedPayloadSchema,
  ProcessCompletedEnvelopeSchema,
  ProcessFailedPayloadSchema,
  ProcessFailedEnvelopeSchema,
};

export type {
  ProcessRequestedPayload,
  ProcessRequestedEnvelope,
  ProcessProgressedPayload,
  ProcessProgressedEnvelope,
  ProcessCompletedPayload,
  ProcessCompletedEnvelope,
  ProcessFailedPayload,
  ProcessFailedEnvelope,
};

export const ImportMessageEnvelopeSchema = z.discriminatedUnion('type', [
  ProcessRequestedEnvelopeSchema,
  ProcessProgressedEnvelopeSchema,
  ProcessCompletedEnvelopeSchema,
  ProcessFailedEnvelopeSchema,
]);

export type ImportMessageEnvelope = z.infer<typeof ImportMessageEnvelopeSchema>;
