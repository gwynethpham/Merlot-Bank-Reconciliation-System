import {
  ENVELOPE_VERSION,
  QUEUES,
  ROUTING_KEYS,
  commandMessageId,
  type ProcessFailedEnvelope,
  type ProcessRequestedEnvelope,
} from '@bankrec/contracts';
import type { PinoLogger } from '@bankrec/common';
import type { ProcessingMetricsPort } from './ports/processing-metrics.port.js';
import type { ProcessingJobRepositoryPort } from './ports/processing-job.repository.port.js';
import { computeEventSeq } from './progress-throttle.js';

export const DELIVERY_LIMIT_EXCEEDED_REASON = 'DELIVERY_LIMIT_EXCEEDED' as const;

export class HandleDlqUseCase {
  constructor(
    private readonly jobRepo: ProcessingJobRepositoryPort,
    private readonly logger?: PinoLogger,
    private readonly metrics?: Pick<ProcessingMetricsPort, 'incDlqMessages' | 'incDlqDepth'>,
  ) {}

  async execute(envelope: ProcessRequestedEnvelope): Promise<void> {
    const { jobId, fileName, attempt } = envelope.payload;

    const updated = await this.jobRepo.markFailedFromDlq({
      jobId,
      fileName,
      attempt,
      commandMessageId: envelope.messageId,
      failureReason: DELIVERY_LIMIT_EXCEEDED_REASON,
      buildEnvelope: ({ validRows, invalidRows }): ProcessFailedEnvelope => {
        const seq = computeEventSeq(attempt, validRows + invalidRows, true);
        return {
          messageId: commandMessageId(jobId, `dlq-failed:${seq}`, attempt),
          type: ROUTING_KEYS.PROCESS_FAILED,
          version: ENVELOPE_VERSION,
          correlationId: jobId,
          causationId: envelope.messageId,
          seq,
          occurredAt: new Date().toISOString(),
          payload: {
            jobId,
            attempt,
            failureReason: DELIVERY_LIMIT_EXCEEDED_REASON,
            validRows,
            invalidRows,
          },
        };
      },
    });

    this.metrics?.incDlqMessages(QUEUES.IMPORT_COMMANDS_DLQ);
    if (updated) {
      this.metrics?.incDlqDepth(QUEUES.IMPORT_COMMANDS_DLQ, 1);
    }

    this.logger?.warn(
      {
        event: 'dlq_command_processed',
        jobId,
        attempt,
        updated,
        failureReason: DELIVERY_LIMIT_EXCEEDED_REASON,
      },
      updated
        ? 'Dead-lettered command marked FAILED (DELIVERY_LIMIT_EXCEEDED) and failed event queued'
        : 'Dead-lettered command ignored because job is already terminal',
    );
  }
}
