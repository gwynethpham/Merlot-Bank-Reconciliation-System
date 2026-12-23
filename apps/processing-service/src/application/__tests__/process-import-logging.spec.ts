import { randomUUID } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { ENVELOPE_VERSION, ROUTING_KEYS, commandMessageId } from '@bankrec/contracts';
import { createPinoLogger } from '@bankrec/common';
import { ParserRegistry } from '../../infrastructure/parsers/parser.registry.js';
import type { BatchWriterPort } from '../ports/batch-writer.port.js';
import type { ObjectReaderPort } from '../ports/object-reader.port.js';
import type {
  ProcessingJobRecord,
  ProcessingJobRepositoryPort,
} from '../ports/processing-job.repository.port.js';
import { ProcessImportUseCase } from '../process-import.use-case.js';

describe('R-6 ProcessImportUseCase PII-Safe Error Logging', () => {
  it('R-6: never leaks raw transaction content or PostgreSQL DatabaseError.where/detail into application logs', async () => {
    const jobId = randomUUID();
    const logChunks: string[] = [];
    const dest = new PassThrough();
    dest.on('data', (chunk: Buffer) => {
      logChunks.push(chunk.toString('utf8'));
    });
    const logger = createPinoLogger({
      service: 'processing-test',
      level: 'info',
      destination: dest,
    });

    const jobRecord: ProcessingJobRecord = {
      jobId,
      fileName: 'pii.csv',
      status: 'PROCESSING',
      attempt: 1,
      commandMessageId: commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 1),
      lockedBy: 'worker-pii-test',
      leaseUntil: new Date(Date.now() + 60_000),
      lastSheetNo: 0,
      lastRowNo: 0,
      validRows: 0,
      invalidRows: 0,
      failureReason: null,
    };

    const jobRepo: ProcessingJobRepositoryPort = {
      upsertJob: async () => ({ ...jobRecord, status: 'QUEUED' }),
      acquireLease: async () => jobRecord,
      renewLease: async () => true,
      releaseLease: async () => undefined,
      emitProgressEvent: async () => undefined,
      completeJob: async () => true,
      failJob: async () => true,
      reemitTerminalEvent: async () => undefined,
      releaseLeaseAndEnqueueResume: async () => true,
      markFailedFromDlq: async () => true,
    };

    const failingBatchWriter: BatchWriterPort = {
      writeBatch: async () => {
        const dbErr = Object.assign(new Error('invalid byte sequence for encoding "UTF8"'), {
          code: '22021',
          where: 'COPY ledger.transactions, line 1: "SECRET_JOHN_DOE_999"',
          detail: 'Row contains SECRET_JANE_DOE_777',
        });
        throw dbErr;
      },
    };

    const objectReader: ObjectReaderPort = {
      getObjectStream: async () =>
        Readable.from([
          Buffer.from(
            'date,content,amount,type\n21/03/2020 10:20:11,SECRET_JOHN_DOE_999,+100.000,Deposit\n',
            'utf8',
          ),
        ]),
    };

    const useCase = new ProcessImportUseCase(
      jobRepo,
      failingBatchWriter,
      objectReader,
      new ParserRegistry(),
      { batchSize: 10, leaseDurationMs: 60_000 },
      logger,
    );

    const disp = await useCase.execute(
      {
        messageId: jobRecord.commandMessageId,
        type: ROUTING_KEYS.PROCESS_REQUESTED,
        version: ENVELOPE_VERSION,
        correlationId: jobId,
        causationId: null,
        seq: 1,
        occurredAt: new Date().toISOString(),
        payload: { jobId, fileName: 'pii.csv', storageKey: `imports/${jobId}/source`, attempt: 1 },
      },
      { workerId: 'worker-pii-test', shouldStop: () => false },
    );

    expect(disp).toBe('NACK_REQUEUE');

    const fullLog = logChunks.join('');
    expect(fullLog).toContain('job_transient_error');
    expect(fullLog).toContain('22021');
    expect(fullLog).not.toContain('SECRET_JOHN_DOE_999');
    expect(fullLog).not.toContain('SECRET_JANE_DOE_777');
  });
});
