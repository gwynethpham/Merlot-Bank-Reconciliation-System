import type {
  ProcessCompletedEnvelope,
  ProcessFailedEnvelope,
  ProcessProgressedEnvelope,
  ProcessRequestedEnvelope,
  RoutingKey,
} from '@bankrec/contracts';

export const PROCESSING_JOB_REPOSITORY_TOKEN = Symbol('PROCESSING_JOB_REPOSITORY');

export type ProcessingJobStatus =
  'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'COMPLETED_WITH_ERRORS' | 'FAILED';

export interface ProcessingJobRecord {
  readonly jobId: string;
  readonly fileName: string;
  readonly status: ProcessingJobStatus;
  readonly attempt: number;
  readonly commandMessageId: string;
  readonly lockedBy: string | null;
  readonly leaseUntil: Date | null;
  readonly lastSheetNo: number;
  readonly lastRowNo: number;
  readonly validRows: number;
  readonly invalidRows: number;
  readonly failureReason: string | null;
}

export interface UpsertProcessingJobInput {
  readonly jobId: string;
  readonly fileName: string;
  readonly attempt: number;
  readonly commandMessageId: string;
}

export interface AcquireLeaseInput {
  readonly jobId: string;
  readonly workerId: string;
  readonly leaseDurationMs: number;
  readonly attempt: number;
}

export interface CompleteJobInput {
  readonly jobId: string;
  readonly workerId: string;
  readonly attempt: number;
  readonly status: 'COMPLETED' | 'COMPLETED_WITH_ERRORS';
  readonly envelope: ProcessCompletedEnvelope;
}

export interface FailJobInput {
  readonly jobId: string;
  readonly workerId: string;
  readonly attempt: number;
  readonly failureReason: string;
  readonly envelope: ProcessFailedEnvelope;
}

export interface ReleaseAndResumeInput {
  readonly jobId: string;
  readonly workerId: string;
  readonly attempt: number;
  readonly envelope: ProcessRequestedEnvelope;
}

export interface MarkFailedFromDlqInput {
  readonly jobId: string;
  readonly fileName: string;
  readonly attempt: number;
  readonly commandMessageId: string;
  readonly failureReason: 'DELIVERY_LIMIT_EXCEEDED';
  readonly buildEnvelope: (counts: {
    readonly validRows: number;
    readonly invalidRows: number;
  }) => ProcessFailedEnvelope;
}

export interface ProcessingJobRepositoryPort {
  upsertJob(input: UpsertProcessingJobInput): Promise<ProcessingJobRecord>;
  acquireLease(input: AcquireLeaseInput): Promise<ProcessingJobRecord | null>;
  renewLease(input: AcquireLeaseInput): Promise<boolean>;
  releaseLease(input: { readonly jobId: string; readonly workerId: string }): Promise<void>;
  emitProgressEvent(envelope: ProcessProgressedEnvelope): Promise<void>;
  completeJob(input: CompleteJobInput): Promise<boolean>;
  failJob(input: FailJobInput): Promise<boolean>;
  reemitTerminalEvent(input: {
    readonly routingKey: RoutingKey;
    readonly envelope: ProcessCompletedEnvelope | ProcessFailedEnvelope;
  }): Promise<void>;
  releaseLeaseAndEnqueueResume(input: ReleaseAndResumeInput): Promise<boolean>;
  markFailedFromDlq(input: MarkFailedFromDlqInput): Promise<boolean>;
}
