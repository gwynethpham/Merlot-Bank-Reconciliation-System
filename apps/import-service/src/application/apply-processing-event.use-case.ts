import { Inject, Injectable } from '@nestjs/common';
import { AppLoggerService } from '@bankrec/common';
import {
  ProcessCompletedEnvelopeSchema,
  ProcessFailedEnvelopeSchema,
  ProcessProgressedEnvelopeSchema,
  ROUTING_KEYS,
} from '@bankrec/contracts';
import {
  IMPORT_JOB_REPOSITORY_TOKEN,
  type ApplyProcessingEventResult,
  type ImportJobRepositoryPort,
  type ProcessingEventEnvelope,
} from './ports/import-job.repository.port.js';

export function parseProcessingEventEnvelope(raw: unknown): ProcessingEventEnvelope | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const type = (raw as Record<string, unknown>)['type'];
  if (type === ROUTING_KEYS.PROCESS_PROGRESSED) {
    const parsed = ProcessProgressedEnvelopeSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }
  if (type === ROUTING_KEYS.PROCESS_COMPLETED) {
    const parsed = ProcessCompletedEnvelopeSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }
  if (type === ROUTING_KEYS.PROCESS_FAILED) {
    const parsed = ProcessFailedEnvelopeSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }
  return null;
}

@Injectable()
export class ApplyProcessingEventUseCase {
  constructor(
    @Inject(IMPORT_JOB_REPOSITORY_TOKEN)
    private readonly repo: ImportJobRepositoryPort,
    @Inject(AppLoggerService) private readonly logger: AppLoggerService,
  ) {}

  async execute(rawEnvelope: unknown): Promise<ApplyProcessingEventResult | null> {
    const envelope = parseProcessingEventEnvelope(rawEnvelope);
    if (!envelope) {
      this.logger.warn(
        { event: 'invalid_processing_event_dropped' },
        ApplyProcessingEventUseCase.name,
      );
      return null;
    }

    const result = await this.repo.applyProcessingEvent(envelope);

    this.logger.log(
      {
        event: 'processing_event_handled',
        messageId: envelope.messageId,
        type: envelope.type,
        jobId: envelope.payload.jobId,
        seq: envelope.seq,
        duplicateMessage: result.duplicateMessage,
        applied: result.applied,
      },
      ApplyProcessingEventUseCase.name,
    );

    return result;
  }
}
