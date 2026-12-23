import type {
  DuplicateOfSummary,
  ProcessCompletedEnvelope,
  ProcessFailedEnvelope,
  ProcessProgressedEnvelope,
} from '@bankrec/contracts';
import type { ImportJobRecord } from '../../domain/job-state.js';

export const IMPORT_JOB_REPOSITORY_TOKEN = Symbol('IMPORT_JOB_REPOSITORY');

export interface CreateUploadingJobInput {
  readonly id: string;
  readonly fileName: string;
  readonly storageKey: string;
  readonly uploadedBy: string;
  readonly idempotencyKey: string | null;
}

export type CreateUploadingJobResult =
  | { readonly created: true; readonly job: ImportJobRecord }
  | { readonly created: false; readonly existing: ImportJobRecord };

export interface FinalizeUploadInput {
  readonly jobId: string;
  readonly fileName: string;
  readonly fileSize: number;
  readonly checksum: string;
  readonly storageKey: string;
}

export type FinalizeUploadResult =
  | { readonly kind: 'queued'; readonly job: ImportJobRecord }
  | {
      readonly kind: 'duplicate';
      readonly job: ImportJobRecord;
      readonly duplicateOf: DuplicateOfSummary;
    };

export type LifecycleTransitionResult =
  | { readonly outcome: 'transitioned'; readonly job: ImportJobRecord }
  | { readonly outcome: 'idempotent'; readonly job: ImportJobRecord }
  | { readonly outcome: 'invalid_state'; readonly job: ImportJobRecord; readonly reason: string }
  | { readonly outcome: 'not_found' };

export type ProcessingEventEnvelope =
  ProcessProgressedEnvelope | ProcessCompletedEnvelope | ProcessFailedEnvelope;

export interface ApplyProcessingEventResult {
  readonly duplicateMessage: boolean;
  readonly applied: boolean;
}

export interface StaleUploadingJob {
  readonly id: string;
  readonly storageKey: string;
}

export interface PendingObjectCleanup {
  readonly storageKey: string;
  readonly jobId: string;
  readonly attempts: number;
}

export interface ImportJobRepositoryPort {
  findById(jobId: string): Promise<ImportJobRecord | null>;
  findByIdForOwner(jobId: string, uploadedBy: string): Promise<ImportJobRecord | null>;
  findByIdempotencyKey(uploadedBy: string, idempotencyKey: string): Promise<ImportJobRecord | null>;
  findDuplicateSummary(jobId: string): Promise<DuplicateOfSummary | null>;
  createUploadingJob(input: CreateUploadingJobInput): Promise<CreateUploadingJobResult>;
  deleteUploadingJob(jobId: string): Promise<void>;
  finalizeUpload(input: FinalizeUploadInput): Promise<FinalizeUploadResult>;
  confirmJob(jobId: string, uploadedBy: string): Promise<LifecycleTransitionResult>;
  cancelJob(jobId: string, uploadedBy: string): Promise<LifecycleTransitionResult>;
  retryJob(jobId: string, uploadedBy: string): Promise<LifecycleTransitionResult>;
  applyProcessingEvent(envelope: ProcessingEventEnvelope): Promise<ApplyProcessingEventResult>;
  reapStaleUploadingJobs(olderThanMs: number, limit: number): Promise<readonly StaleUploadingJob[]>;
  enqueueObjectCleanup(input: {
    readonly storageKey: string;
    readonly jobId: string;
    readonly lastError?: string;
  }): Promise<void>;
  claimPendingObjectCleanups(limit: number): Promise<readonly PendingObjectCleanup[]>;
  completeObjectCleanup(storageKey: string): Promise<void>;
  rescheduleObjectCleanup(input: {
    readonly storageKey: string;
    readonly errorName: string;
    readonly backoffMs: number;
  }): Promise<void>;
  expireIdempotencyKeys(olderThanMs: number): Promise<number>;
  withReaperLock<T>(
    work: () => Promise<T>,
  ): Promise<{ readonly acquired: boolean; readonly result?: T }>;
}
