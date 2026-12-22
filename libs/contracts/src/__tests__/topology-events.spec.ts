import {
  DELIVERY_LIMIT,
  EXCHANGES,
  EXCHANGE_TYPES,
  ImportMessageEnvelopeSchema,
  ProcessCompletedEnvelopeSchema,
  ProcessFailedEnvelopeSchema,
  ProcessProgressedEnvelopeSchema,
  ProcessRequestedEnvelopeSchema,
  QUEUES,
  QUEUE_TYPE,
  ROUTING_KEYS,
} from '../index.js';

const BASE = {
  messageId: '11111111-1111-4111-8111-111111111111',
  version: 1,
  correlationId: '22222222-2222-4222-8222-222222222222',
  causationId: null,
  seq: 1,
  occurredAt: '2026-12-22T03:10:00Z',
};

describe('Topology & Events', () => {
  it('AC-6: exports exact RabbitMQ exchanges, quorum queues, routing keys, and delivery limit from §4', () => {
    expect(EXCHANGES).toEqual({
      COMMANDS: 'import.commands',
      EVENTS: 'import.events',
      DLX: 'import.dlx',
    });
    expect(EXCHANGE_TYPES).toEqual({
      'import.commands': 'direct',
      'import.events': 'topic',
      'import.dlx': 'direct',
    });
    expect(QUEUES).toEqual({
      IMPORT_COMMANDS: 'import.commands.q',
      IMPORT_EVENTS_IMPORT_SERVICE: 'import.events.import-service.q',
      IMPORT_COMMANDS_DLQ: 'import.commands.dlq',
    });
    expect(ROUTING_KEYS).toEqual({
      PROCESS_REQUESTED: 'import.process.requested',
      PROCESS_PROGRESSED: 'import.process.progressed',
      PROCESS_COMPLETED: 'import.process.completed',
      PROCESS_FAILED: 'import.process.failed',
    });
    expect(QUEUE_TYPE).toBe('quorum');
    expect(DELIVERY_LIMIT).toBe(3);
  });

  it('AC-6: validates all 4 event envelopes and rejects malformed payloads', () => {
    const requested = ProcessRequestedEnvelopeSchema.parse({
      ...BASE,
      type: ROUTING_KEYS.PROCESS_REQUESTED,
      payload: {
        jobId: BASE.correlationId,
        fileName: 'dec.csv',
        storageKey: `imports/${BASE.correlationId}/source`,
        attempt: 1,
        resume: false,
      },
    });
    expect(requested.type).toBe('import.process.requested');

    const progressed = ProcessProgressedEnvelopeSchema.parse({
      ...BASE,
      type: ROUTING_KEYS.PROCESS_PROGRESSED,
      payload: {
        jobId: BASE.correlationId,
        attempt: 1,
        lastSheetNo: 1,
        lastRowNo: 10000,
        validRows: 9995,
        invalidRows: 5,
      },
    });
    expect(progressed.payload.lastRowNo).toBe(10000);

    const completed = ProcessCompletedEnvelopeSchema.parse({
      ...BASE,
      type: ROUTING_KEYS.PROCESS_COMPLETED,
      payload: {
        jobId: BASE.correlationId,
        attempt: 1,
        validRows: 999998,
        invalidRows: 2,
        status: 'COMPLETED_WITH_ERRORS',
      },
    });
    expect(completed.payload.status).toBe('COMPLETED_WITH_ERRORS');

    const failed = ProcessFailedEnvelopeSchema.parse({
      ...BASE,
      type: ROUTING_KEYS.PROCESS_FAILED,
      payload: {
        jobId: BASE.correlationId,
        attempt: 1,
        failureReason: 'INVALID_HEADER',
        validRows: 0,
        invalidRows: 0,
      },
    });
    expect(failed.payload.failureReason).toBe('INVALID_HEADER');

    expect(ImportMessageEnvelopeSchema.safeParse(completed).success).toBe(true);

    const invalidCompleted = ProcessCompletedEnvelopeSchema.safeParse({
      ...BASE,
      type: ROUTING_KEYS.PROCESS_COMPLETED,
      payload: {
        jobId: BASE.correlationId,
        attempt: 0,
        validRows: -1,
        invalidRows: 0,
        status: 'PROCESSING',
      },
    });
    expect(invalidCompleted.success).toBe(false);

    const invalidFailed = ProcessFailedEnvelopeSchema.safeParse({
      ...BASE,
      type: ROUTING_KEYS.PROCESS_FAILED,
      payload: {
        jobId: BASE.correlationId,
        attempt: 1,
        failureReason: '',
        validRows: 0,
        invalidRows: 0,
      },
    });
    expect(invalidFailed.success).toBe(false);
  });
});
