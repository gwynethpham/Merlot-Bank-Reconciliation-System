import {
  ENVELOPE_VERSION,
  ROUTING_KEYS,
  commandMessageId,
  resumeMessageId,
  type ProcessCompletedEnvelope,
  type ProcessFailedEnvelope,
  type ProcessProgressedEnvelope,
  type ProcessRequestedEnvelope,
} from '@bankrec/contracts';
import type { ImportFileType, PinoLogger } from '@bankrec/common';
import { validateRow, type ValidatedTransaction } from '../domain/index.js';
import type { ParserRegistry } from '../infrastructure/parsers/parser.registry.js';
import { LeaseLostError, UnrecoverableFileError } from './errors.js';
import type { BatchWriterPort, RowErrorRecord } from './ports/batch-writer.port.js';
import type { ObjectReaderPort } from './ports/object-reader.port.js';
import type { ProcessingMetricsPort } from './ports/processing-metrics.port.js';
import type {
  ProcessingJobRecord,
  ProcessingJobRepositoryPort,
} from './ports/processing-job.repository.port.js';
import { ProgressThrottle, computeEventSeq, isAtOrBeforeCheckpoint } from './progress-throttle.js';

export type CommandDisposition = 'ACK' | 'NACK_REQUEUE';

export interface ProcessImportConfig {
  readonly batchSize: number;
  readonly leaseDurationMs: number;
  readonly progressIntervalMs?: number;
}

export interface ProcessExecutionContext {
  readonly workerId: string;
  readonly shouldStop: () => boolean;
}

function sanitizeErrorForLog(err: unknown): {
  readonly errorName: string;
  readonly errorCode?: string;
} {
  if (err instanceof Error) {
    const code =
      'code' in err && typeof (err as { code?: unknown }).code === 'string'
        ? (err as { code: string }).code
        : undefined;
    return {
      errorName: err.name,
      ...(code ? { errorCode: code } : {}),
    };
  }
  return { errorName: typeof err };
}

function detectFileType(fileName: string): ImportFileType {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.xlsx')) {
    return 'xlsx';
  }
  if (lower.endsWith('.csv')) {
    return 'csv';
  }
  return 'unknown';
}

export class ProcessImportUseCase {
  private readonly progressThrottle: ProgressThrottle;

  constructor(
    private readonly jobRepo: ProcessingJobRepositoryPort,
    private readonly batchWriter: BatchWriterPort,
    private readonly objectReader: ObjectReaderPort,
    private readonly parserRegistry: ParserRegistry,
    private readonly config: ProcessImportConfig,
    private readonly logger?: PinoLogger,
    private readonly metrics?: ProcessingMetricsPort,
  ) {
    this.progressThrottle = new ProgressThrottle(config.progressIntervalMs ?? 1000);
  }

  async execute(
    envelope: ProcessRequestedEnvelope,
    context: ProcessExecutionContext,
  ): Promise<CommandDisposition> {
    const { jobId, fileName, storageKey, attempt } = envelope.payload;

    const upserted = await this.jobRepo.upsertJob({
      jobId,
      fileName,
      attempt,
      commandMessageId: envelope.messageId,
    });

    if (this.isTerminalForAttempt(upserted, attempt)) {
      await this.reemitTerminal(upserted, envelope);
      this.logger?.info(
        { event: 'job_already_terminal', jobId, status: upserted.status, attempt },
        'Terminal job command received; re-emitted terminal event and acked',
      );
      return 'ACK';
    }

    const leased = await this.jobRepo.acquireLease({
      jobId,
      workerId: context.workerId,
      leaseDurationMs: this.config.leaseDurationMs,
    });

    if (!leased) {
      this.logger?.info(
        { event: 'job_locked_by_other_worker', jobId, attempt },
        'Job is currently locked by another live worker; acking duplicate command',
      );
      return 'ACK';
    }

    let checkpointSheetNo = leased.lastSheetNo;
    let checkpointRowNo = leased.lastRowNo;
    let validRowsTotal = leased.validRows;
    let invalidRowsTotal = leased.invalidRows;
    const fileType = detectFileType(fileName);
    const jobStartedAt = performance.now();
    let rowsProcessedInRun = 0;

    let pendingValid: ValidatedTransaction[] = [];
    let pendingErrors: RowErrorRecord[] = [];
    let lastBufferedSheetNo = checkpointSheetNo;
    let lastBufferedRowNo = checkpointRowNo;

    let sourceStream: Awaited<ReturnType<ObjectReaderPort['getObjectStream']>> | null = null;

    try {
      if (context.shouldStop()) {
        await this.enqueueShutdownResume(
          envelope,
          context.workerId,
          checkpointSheetNo,
          checkpointRowNo,
        );
        return 'ACK';
      }

      sourceStream = await this.objectReader.getObjectStream(storageKey);

      for await (const rawRow of this.parserRegistry.parseStream(sourceStream)) {
        if (
          isAtOrBeforeCheckpoint(rawRow.sheetNo, rawRow.rowNo, checkpointSheetNo, checkpointRowNo)
        ) {
          continue;
        }

        const validation = validateRow(rawRow);
        if (validation.ok) {
          pendingValid.push(validation.transaction);
        } else {
          pendingErrors.push({
            sheetNo: rawRow.sheetNo,
            sheetName: rawRow.sheetName,
            rowNo: rawRow.rowNo,
            rawData: rawRow.rawData,
            errors: validation.errors,
          });
        }

        lastBufferedSheetNo = rawRow.sheetNo;
        lastBufferedRowNo = rawRow.rowNo;

        if (pendingValid.length + pendingErrors.length >= this.config.batchSize) {
          const batchValidCount = pendingValid.length;
          const batchErrorCount = pendingErrors.length;
          const batchStartedAt = performance.now();
          const result = await this.batchWriter.writeBatch({
            jobId,
            workerId: context.workerId,
            expectedSheetNo: checkpointSheetNo,
            expectedRowNo: checkpointRowNo,
            newSheetNo: lastBufferedSheetNo,
            newRowNo: lastBufferedRowNo,
            leaseDurationMs: this.config.leaseDurationMs,
            validRows: pendingValid,
            errorRows: pendingErrors,
          });
          this.metrics?.observeBatchDuration(fileType, (performance.now() - batchStartedAt) / 1000);
          this.metrics?.incRowsProcessed(fileType, 'valid', batchValidCount);
          this.metrics?.incRowsProcessed(fileType, 'invalid', batchErrorCount);
          rowsProcessedInRun += batchValidCount + batchErrorCount;

          checkpointSheetNo = result.lastSheetNo;
          checkpointRowNo = result.lastRowNo;
          validRowsTotal = result.validRows;
          invalidRowsTotal = result.invalidRows;
          pendingValid = [];
          pendingErrors = [];

          if (this.progressThrottle.shouldEmit(jobId)) {
            const seq = computeEventSeq(attempt, validRowsTotal + invalidRowsTotal, false);
            const progressEnvelope: ProcessProgressedEnvelope = {
              messageId: commandMessageId(jobId, `progressed:${seq}`, attempt),
              type: ROUTING_KEYS.PROCESS_PROGRESSED,
              version: ENVELOPE_VERSION,
              correlationId: jobId,
              causationId: envelope.messageId,
              seq,
              occurredAt: new Date().toISOString(),
              payload: {
                jobId,
                attempt,
                lastSheetNo: checkpointSheetNo,
                lastRowNo: checkpointRowNo,
                validRows: validRowsTotal,
                invalidRows: invalidRowsTotal,
              },
            };
            await this.jobRepo.emitProgressEvent(progressEnvelope);
          }

          if (context.shouldStop()) {
            await this.enqueueShutdownResume(
              envelope,
              context.workerId,
              checkpointSheetNo,
              checkpointRowNo,
            );
            return 'ACK';
          }
        }
      }

      if (pendingValid.length + pendingErrors.length > 0) {
        const batchValidCount = pendingValid.length;
        const batchErrorCount = pendingErrors.length;
        const batchStartedAt = performance.now();
        const result = await this.batchWriter.writeBatch({
          jobId,
          workerId: context.workerId,
          expectedSheetNo: checkpointSheetNo,
          expectedRowNo: checkpointRowNo,
          newSheetNo: lastBufferedSheetNo,
          newRowNo: lastBufferedRowNo,
          leaseDurationMs: this.config.leaseDurationMs,
          validRows: pendingValid,
          errorRows: pendingErrors,
        });
        this.metrics?.observeBatchDuration(fileType, (performance.now() - batchStartedAt) / 1000);
        this.metrics?.incRowsProcessed(fileType, 'valid', batchValidCount);
        this.metrics?.incRowsProcessed(fileType, 'invalid', batchErrorCount);
        rowsProcessedInRun += batchValidCount + batchErrorCount;

        checkpointSheetNo = result.lastSheetNo;
        checkpointRowNo = result.lastRowNo;
        validRowsTotal = result.validRows;
        invalidRowsTotal = result.invalidRows;
        pendingValid = [];
        pendingErrors = [];
      }

      const finalStatus = invalidRowsTotal > 0 ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED';
      const seq = computeEventSeq(attempt, validRowsTotal + invalidRowsTotal, true);
      const completedEnvelope: ProcessCompletedEnvelope = {
        messageId: commandMessageId(jobId, `completed:${seq}`, attempt),
        type: ROUTING_KEYS.PROCESS_COMPLETED,
        version: ENVELOPE_VERSION,
        correlationId: jobId,
        causationId: envelope.messageId,
        seq,
        occurredAt: new Date().toISOString(),
        payload: {
          jobId,
          attempt,
          validRows: validRowsTotal,
          invalidRows: invalidRowsTotal,
          status: finalStatus,
        },
      };

      const completed = await this.jobRepo.completeJob({
        jobId,
        workerId: context.workerId,
        status: finalStatus,
        envelope: completedEnvelope,
      });

      if (!completed) {
        this.logger?.warn(
          { event: 'job_complete_lease_lost', jobId, workerId: context.workerId },
          'Lease lost before terminal completion commit; acking zombie delivery',
        );
      } else {
        const durationSeconds = Math.max((performance.now() - jobStartedAt) / 1000, 0.0001);
        this.metrics?.observeJobDuration(fileType, finalStatus, durationSeconds);
        this.metrics?.setRowsPerSecond(fileType, rowsProcessedInRun / durationSeconds);
        this.logger?.info(
          {
            event: 'job_completed',
            jobId,
            status: finalStatus,
            validRows: validRowsTotal,
            invalidRows: invalidRowsTotal,
          },
          'Import job processing completed',
        );
      }

      return 'ACK';
    } catch (err: unknown) {
      if (err instanceof LeaseLostError) {
        this.logger?.warn(
          { event: 'job_lease_lost', jobId, workerId: context.workerId },
          'Zombie worker blocked by fencing; dropping message',
        );
        return 'ACK';
      }

      if (err instanceof UnrecoverableFileError) {
        const seq = computeEventSeq(attempt, validRowsTotal + invalidRowsTotal, true);
        const failedEnvelope: ProcessFailedEnvelope = {
          messageId: commandMessageId(jobId, `failed:${err.code}:${seq}`, attempt),
          type: ROUTING_KEYS.PROCESS_FAILED,
          version: ENVELOPE_VERSION,
          correlationId: jobId,
          causationId: envelope.messageId,
          seq,
          occurredAt: new Date().toISOString(),
          payload: {
            jobId,
            attempt,
            failureReason: err.code,
            validRows: validRowsTotal,
            invalidRows: invalidRowsTotal,
          },
        };

        await this.jobRepo.failJob({
          jobId,
          workerId: context.workerId,
          failureReason: err.code,
          envelope: failedEnvelope,
        });

        const durationSeconds = Math.max((performance.now() - jobStartedAt) / 1000, 0.0001);
        this.metrics?.observeJobDuration(fileType, 'FAILED', durationSeconds);

        this.logger?.warn(
          {
            event: 'job_failed_unrecoverable',
            jobId,
            failureReason: err.code,
            validRows: validRowsTotal,
            invalidRows: invalidRowsTotal,
          },
          'Unrecoverable file error; marked job FAILED and acked',
        );
        return 'ACK';
      }

      const safeErr = sanitizeErrorForLog(err);
      this.logger?.error(
        {
          event: 'job_transient_error',
          jobId,
          workerId: context.workerId,
          ...safeErr,
        },
        'Transient processing error; releasing lease and requeuing message',
      );
      await this.jobRepo.releaseLease({ jobId, workerId: context.workerId }).catch(() => undefined);
      return 'NACK_REQUEUE';
    } finally {
      this.progressThrottle.clear(jobId);
      if (sourceStream && !sourceStream.destroyed) {
        sourceStream.destroy();
      }
    }
  }

  private isTerminalForAttempt(job: ProcessingJobRecord, incomingAttempt: number): boolean {
    if (job.status === 'COMPLETED' || job.status === 'COMPLETED_WITH_ERRORS') {
      return true;
    }
    return job.status === 'FAILED' && incomingAttempt <= job.attempt;
  }

  private async reemitTerminal(
    job: ProcessingJobRecord,
    commandEnvelope: ProcessRequestedEnvelope,
  ): Promise<void> {
    const seq = computeEventSeq(job.attempt, job.validRows + job.invalidRows, true);
    if (job.status === 'COMPLETED' || job.status === 'COMPLETED_WITH_ERRORS') {
      const completedEnvelope: ProcessCompletedEnvelope = {
        messageId: commandMessageId(
          job.jobId,
          `reemit-completed:${commandEnvelope.messageId}`,
          job.attempt,
        ),
        type: ROUTING_KEYS.PROCESS_COMPLETED,
        version: ENVELOPE_VERSION,
        correlationId: job.jobId,
        causationId: commandEnvelope.messageId,
        seq,
        occurredAt: new Date().toISOString(),
        payload: {
          jobId: job.jobId,
          attempt: job.attempt,
          validRows: job.validRows,
          invalidRows: job.invalidRows,
          status: job.status,
        },
      };
      await this.jobRepo.reemitTerminalEvent({
        routingKey: ROUTING_KEYS.PROCESS_COMPLETED,
        envelope: completedEnvelope,
      });
      return;
    }

    const failedEnvelope: ProcessFailedEnvelope = {
      messageId: commandMessageId(
        job.jobId,
        `reemit-failed:${commandEnvelope.messageId}`,
        job.attempt,
      ),
      type: ROUTING_KEYS.PROCESS_FAILED,
      version: ENVELOPE_VERSION,
      correlationId: job.jobId,
      causationId: commandEnvelope.messageId,
      seq,
      occurredAt: new Date().toISOString(),
      payload: {
        jobId: job.jobId,
        attempt: job.attempt,
        failureReason: job.failureReason ?? 'UNKNOWN_FAILURE',
        validRows: job.validRows,
        invalidRows: job.invalidRows,
      },
    };
    await this.jobRepo.reemitTerminalEvent({
      routingKey: ROUTING_KEYS.PROCESS_FAILED,
      envelope: failedEnvelope,
    });
  }

  private async enqueueShutdownResume(
    envelope: ProcessRequestedEnvelope,
    workerId: string,
    lastSheetNo: number,
    lastRowNo: number,
  ): Promise<void> {
    const { jobId, fileName, storageKey, attempt } = envelope.payload;
    const resumeEnvelope: ProcessRequestedEnvelope = {
      messageId: resumeMessageId(jobId, attempt, lastSheetNo, lastRowNo),
      type: ROUTING_KEYS.PROCESS_REQUESTED,
      version: ENVELOPE_VERSION,
      correlationId: jobId,
      causationId: envelope.messageId,
      seq: computeEventSeq(attempt, lastRowNo, false),
      occurredAt: new Date().toISOString(),
      payload: {
        jobId,
        fileName,
        storageKey,
        attempt,
        resume: true,
      },
    };

    const released = await this.jobRepo.releaseLeaseAndEnqueueResume({
      jobId,
      workerId,
      envelope: resumeEnvelope,
    });

    this.logger?.info(
      {
        event: 'job_graceful_shutdown_resume_enqueued',
        jobId,
        workerId,
        lastSheetNo,
        lastRowNo,
        released,
        resumeMessageId: resumeEnvelope.messageId,
      },
      'Graceful shutdown released lease and enqueued deterministic resume command',
    );
  }
}
