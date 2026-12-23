import { Readable } from 'node:stream';
import { MetricsService } from '@bankrec/common';
import {
  ENVELOPE_VERSION,
  QUEUES,
  ROUTING_KEYS,
  commandMessageId,
  type ProcessRequestedEnvelope,
} from '@bankrec/contracts';
import { HandleDlqUseCase } from '../application/handle-dlq.use-case.js';
import type { BatchWriteResult, BatchWriterPort } from '../application/ports/batch-writer.port.js';
import type { ObjectReaderPort } from '../application/ports/object-reader.port.js';
import type {
  ProcessingJobRecord,
  ProcessingJobRepositoryPort,
} from '../application/ports/processing-job.repository.port.js';
import { ProcessImportUseCase } from '../application/process-import.use-case.js';
import { ParserRegistry } from '../infrastructure/parsers/parser.registry.js';

describe('Processing Service Prometheus Metrics (AC-10)', () => {
  it('AC-10: records job duration, valid/invalid rows, rows/s, batch duration, and DLQ counters without exposing row content', async () => {
    const jobId = '11111111-2222-4333-8444-555555555555';
    const metrics = new MetricsService({
      service: 'processing-service',
      collectDefaultMetrics: false,
    });

    const csvPayload = [
      'id,date,amount,content,type',
      'TX-1,25/05/2020 08:15:00,+150.000,Sensitive Customer Secret Ref,Deposit',
      'TX-2,25/05/2020 09:00:00,-50.000,Normal Withdrawal,Withdraw',
      'TX-3,31/02/2020 10:00:00,+10.000,Invalid Date Row,Deposit',
    ].join('\n');

    let validRows = 0;
    let invalidRows = 0;
    const baseRecord: ProcessingJobRecord = {
      jobId,
      fileName: 'statement.csv',
      attempt: 1,
      status: 'PROCESSING',
      commandMessageId: commandMessageId(jobId, 'process', 1),
      lastSheetNo: 0,
      lastRowNo: 0,
      validRows: 0,
      invalidRows: 0,
      failureReason: null,
      lockedBy: 'worker-1',
      leaseUntil: new Date(Date.now() + 60_000),
    };

    const jobRepo: ProcessingJobRepositoryPort = {
      upsertJob: async () => baseRecord,
      acquireLease: async () => baseRecord,
      renewLease: async () => true,
      emitProgressEvent: async () => undefined,
      completeJob: async () => true,
      failJob: async () => true,
      reemitTerminalEvent: async () => undefined,
      releaseLease: async () => undefined,
      releaseLeaseAndEnqueueResume: async () => true,
      markFailedFromDlq: async () => true,
    };

    const batchWriter: BatchWriterPort = {
      writeBatch: async (input): Promise<BatchWriteResult> => {
        validRows += input.validRows.length;
        invalidRows += input.errorRows.length;
        return {
          lastSheetNo: input.newSheetNo,
          lastRowNo: input.newRowNo,
          validRows,
          invalidRows,
        };
      },
    };

    const objectReader: ObjectReaderPort = {
      getObjectStream: async () => Readable.from([Buffer.from(csvPayload, 'utf8')]),
    };

    const useCase = new ProcessImportUseCase(
      jobRepo,
      batchWriter,
      objectReader,
      new ParserRegistry(),
      { batchSize: 2, leaseDurationMs: 60_000 },
      undefined,
      metrics,
    );

    const envelope: ProcessRequestedEnvelope = {
      messageId: commandMessageId(jobId, 'process', 1),
      type: ROUTING_KEYS.PROCESS_REQUESTED,
      version: ENVELOPE_VERSION,
      correlationId: jobId,
      causationId: jobId,
      seq: 1,
      occurredAt: new Date().toISOString(),
      payload: {
        jobId,
        fileName: 'statement.csv',
        storageKey: `imports/${jobId}/statement.csv`,
        attempt: 1,
        resume: false,
      },
    };

    const disposition = await useCase.execute(envelope, {
      workerId: 'worker-1',
      shouldStop: () => false,
    });
    expect(disposition).toBe('ACK');

    const dlqUseCase = new HandleDlqUseCase(jobRepo, undefined, metrics);
    await dlqUseCase.execute(envelope);

    const output = await metrics.getMetricsText();

    // 2 valid + 1 invalid across 2 batches (size 2 + tail 1)
    expect(output).toContain(
      'bankrec_import_rows_processed_total{file_type="csv",outcome="valid",service="processing-service"} 2',
    );
    expect(output).toContain(
      'bankrec_import_rows_processed_total{file_type="csv",outcome="invalid",service="processing-service"} 1',
    );
    expect(output).toContain(
      'bankrec_import_batch_duration_seconds_count{service="processing-service",file_type="csv"} 2',
    );
    expect(output).toContain(
      'bankrec_import_job_duration_seconds_count{service="processing-service",file_type="csv",status="COMPLETED_WITH_ERRORS"} 1',
    );
    expect(output).toMatch(
      /bankrec_import_rows_per_second\{file_type="csv",service="processing-service"\}\s+[0-9.]+/,
    );
    expect(output).toContain(
      `bankrec_dlq_messages_total{queue="${QUEUES.IMPORT_COMMANDS_DLQ}",service="processing-service"} 1`,
    );
    expect(output).toContain(
      `bankrec_dlq_depth{queue="${QUEUES.IMPORT_COMMANDS_DLQ}",service="processing-service"} 1`,
    );

    // Zero row content or filename PII in metric exposition
    expect(output).not.toContain('Sensitive Customer Secret Ref');
    expect(output).not.toContain('statement.csv');
    expect(output).not.toContain('TX-1');

    metrics.onApplicationShutdown();
  });
});
