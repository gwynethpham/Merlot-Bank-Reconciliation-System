import type {
  DuplicateOfSummary,
  DuplicateWarningDto,
  ImportJobStatus,
  JobStatusDto,
} from '@bankrec/contracts';

export interface ImportJobRecord {
  readonly id: string;
  readonly fileName: string;
  readonly fileSize: number;
  readonly checksum: string;
  readonly storageKey: string;
  readonly status: ImportJobStatus;
  readonly duplicateOf: string | null;
  readonly uploadedBy: string;
  readonly idempotencyKey: string | null;
  readonly attempt: number;
  readonly validRows: number;
  readonly invalidRows: number;
  readonly lastEventSeq: number;
  readonly failureReason: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly completedAt: Date | null;
}

const ALREADY_IMPORTED_STATUSES: ReadonlySet<ImportJobStatus> = new Set([
  'QUEUED',
  'PROCESSING',
  'COMPLETED',
  'COMPLETED_WITH_ERRORS',
]);

export function countsAsAlreadyImported(
  job: Pick<ImportJobRecord, 'status' | 'validRows' | 'invalidRows'>,
): boolean {
  if (ALREADY_IMPORTED_STATUSES.has(job.status)) {
    return true;
  }
  return job.status === 'FAILED' && (job.validRows > 0 || job.invalidRows > 0);
}

export function canConfirmJob(status: ImportJobStatus): boolean {
  return status === 'AWAITING_CONFIRMATION';
}

export function isConfirmIdempotent(status: ImportJobStatus): boolean {
  return (
    status === 'QUEUED' ||
    status === 'PROCESSING' ||
    status === 'COMPLETED' ||
    status === 'COMPLETED_WITH_ERRORS' ||
    status === 'FAILED'
  );
}

export function canCancelJob(status: ImportJobStatus): boolean {
  return status === 'AWAITING_CONFIRMATION';
}

export function isCancelIdempotent(status: ImportJobStatus): boolean {
  return status === 'CANCELLED';
}

export function canRetryJob(job: Pick<ImportJobRecord, 'status' | 'failureReason'>): boolean {
  return job.status === 'FAILED' && job.failureReason !== 'UPLOAD_ABORTED';
}

export function isRetryIdempotent(job: Pick<ImportJobRecord, 'status' | 'attempt'>): boolean {
  return (job.status === 'QUEUED' || job.status === 'PROCESSING') && job.attempt > 1;
}

export function toJobStatusDto(job: ImportJobRecord): JobStatusDto {
  return {
    jobId: job.id,
    fileName: job.fileName,
    fileSize: job.fileSize,
    checksum: job.checksum,
    status: job.status,
    duplicateOf: job.duplicateOf,
    uploadedBy: job.uploadedBy,
    attempt: job.attempt,
    validRows: job.validRows,
    invalidRows: job.invalidRows,
    failureReason: job.failureReason,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
    completedAt: job.completedAt ? job.completedAt.toISOString() : null,
  };
}

export function toDuplicateWarningDto(
  jobId: string,
  duplicateOf: DuplicateOfSummary,
): DuplicateWarningDto {
  return {
    jobId,
    status: 'AWAITING_CONFIRMATION',
    message: 'This file has already been imported',
    duplicateOf,
  };
}
