import {
  ENVELOPE_VERSION,
  ROUTING_KEYS,
  resumeMessageId,
  type ProcessRequestedEnvelope,
} from '@bankrec/contracts';
import { computeEventSeq } from './progress-throttle.js';

interface ResumeCommandInput {
  readonly jobId: string;
  readonly fileName: string;
  readonly storageKey: string;
  readonly attempt: number;
  readonly commandMessageId: string;
  readonly lastSheetNo: number;
  readonly lastRowNo: number;
}

export function buildResumeCommand(input: ResumeCommandInput): ProcessRequestedEnvelope {
  const { jobId, fileName, storageKey, attempt, commandMessageId, lastSheetNo, lastRowNo } = input;
  return {
    messageId: resumeMessageId(jobId, attempt, lastSheetNo, lastRowNo),
    type: ROUTING_KEYS.PROCESS_REQUESTED,
    version: ENVELOPE_VERSION,
    correlationId: jobId,
    causationId: commandMessageId,
    seq: computeEventSeq(attempt, lastRowNo),
    occurredAt: new Date().toISOString(),
    payload: { jobId, fileName, storageKey, attempt, resume: true },
  };
}
