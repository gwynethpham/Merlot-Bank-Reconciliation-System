import { randomUUID } from 'node:crypto';
import { type MessageBus, type MessageHandler } from '@bankrec/common';
import {
  ENVELOPE_VERSION,
  ROUTING_KEYS,
  commandMessageId,
  resumeMessageId,
} from '@bankrec/contracts';
import { ParserRegistry } from '../../infrastructure/parsers/parser.registry.js';
import { ProcessCommandConsumer } from '../../interface/consumers/process-command.consumer.js';
import {
  type ProcessingJobRecord,
  type ProcessingJobRepositoryPort,
} from '../ports/processing-job.repository.port.js';
import { ProcessImportUseCase } from '../process-import.use-case.js';

describe('AC-2 P7-02 transient failure during shutdown', () => {
  it.each([
    { commitResume: true, expected: ['resume committed', 'ack'] },
    { commitResume: false, expected: ['resume failed'] },
  ])(
    'settles according to the durable resume result ($commitResume)',
    async ({ commitResume, expected }) => {
      const jobId = randomUUID();
      const storageKey = `imports/${jobId}/source`;
      const job: ProcessingJobRecord = {
        jobId,
        fileName: 'shutdown.csv',
        status: 'PROCESSING',
        attempt: 1,
        commandMessageId: commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 1),
        lockedBy: 'worker',
        leaseUntil: new Date(),
        lastSheetNo: 1,
        lastRowNo: 12,
        validRows: 11,
        invalidRows: 0,
        failureReason: null,
      };
      const events: string[] = [];
      let stopping = false;
      const repository: ProcessingJobRepositoryPort = {
        upsertJob: async () => job,
        acquireLease: async () => job,
        renewLease: async () => true,
        releaseLease: async () => {
          events.push('released without resume');
        },
        emitProgressEvent: async () => undefined,
        completeJob: async () => true,
        failJob: async () => true,
        reemitTerminalEvent: async () => undefined,
        releaseLeaseAndEnqueueResume: async ({ envelope }) => {
          expect(envelope.messageId).toBe(resumeMessageId(jobId, 1, 1, 12));
          expect(envelope.payload).toMatchObject({ storageKey, resume: true });
          if (!commitResume) {
            events.push('resume failed');
            throw new Error('database temporarily unavailable');
          }
          events.push('resume committed');
          return true;
        },
        markFailedFromDlq: async () => true,
      };
      const useCase = new ProcessImportUseCase(
        repository,
        {
          writeBatch: async () => {
            throw new Error('No batch expected');
          },
        },
        {
          getObjectStream: async () => {
            stopping = true;
            throw new Error('storage temporarily unavailable');
          },
        },
        new ParserRegistry(),
        { batchSize: 2, leaseDurationMs: 5000 },
      );
      const bus: MessageBus = {
        connect: async () => undefined,
        assertTopology: async () => undefined,
        publish: async () => undefined,
        cancelConsumer: async () => undefined,
        close: async () => undefined,
        isConnected: () => true,
        consume: async (_options, handler: MessageHandler) => {
          await handler({
            content: Buffer.from(
              JSON.stringify({
                messageId: job.commandMessageId,
                type: ROUTING_KEYS.PROCESS_REQUESTED,
                version: ENVELOPE_VERSION,
                correlationId: jobId,
                causationId: null,
                seq: 1,
                occurredAt: new Date().toISOString(),
                payload: { jobId, fileName: job.fileName, storageKey, attempt: 1 },
              }),
            ),
            routingKey: ROUTING_KEYS.PROCESS_REQUESTED,
            messageId: job.commandMessageId,
            correlationId: jobId,
            type: ROUTING_KEYS.PROCESS_REQUESTED,
            deliveryMode: 2,
            redelivered: false,
            deliveryCount: 0,
            headers: {},
            ack: () => {
              events.push('ack');
            },
            nack: () => {
              events.push('nack');
            },
          });
          return 'test-delivery';
        },
      };

      await new ProcessCommandConsumer(bus, useCase, {
        workerId: 'worker',
        prefetch: 1,
        shouldStop: () => stopping,
      }).start();

      expect(events).toEqual(expected);
    },
  );
});
