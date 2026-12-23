import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  PayloadTooLargeException,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { AppLoggerService } from '@bankrec/common';
import type { DuplicateWarningDto, JobStatusDto } from '@bankrec/contracts';
import type { Request } from 'express';
import {
  toDuplicateWarningDto,
  toJobStatusDto,
  type ImportJobRecord,
} from '../domain/job-state.js';
import {
  streamMultipartUpload,
  type StreamedMultipartResult,
} from '../infrastructure/upload/upload-stream.js';
import {
  FileTooLargeError,
  MissingUploadFileError,
  UnsupportedFileTypeError,
  UploadStreamAbortedError,
} from './errors.js';
import {
  IMPORT_JOB_REPOSITORY_TOKEN,
  type ImportJobRepositoryPort,
} from './ports/import-job.repository.port.js';
import { OBJECT_STORAGE_TOKEN, type ObjectStoragePort } from './ports/object-storage.port.js';

export const UPLOAD_CONFIG_TOKEN = Symbol('IMPORT_UPLOAD_CONFIG');

export interface UploadConfig {
  readonly maxFileSize: number;
}

export interface UploadImportCommand {
  readonly request: Request;
  readonly uploadedBy: string;
  readonly idempotencyKey: string | null;
}

export interface UploadImportResponse {
  readonly statusCode: 200 | 201 | 202;
  readonly replayed: boolean;
  readonly body: JobStatusDto | DuplicateWarningDto;
}

@Injectable()
export class UploadImportUseCase {
  constructor(
    @Inject(IMPORT_JOB_REPOSITORY_TOKEN)
    private readonly repo: ImportJobRepositoryPort,
    @Inject(OBJECT_STORAGE_TOKEN)
    private readonly storage: ObjectStoragePort,
    @Inject(UPLOAD_CONFIG_TOKEN)
    private readonly config: UploadConfig,
    @Inject(AppLoggerService) private readonly logger: AppLoggerService,
  ) {}

  async execute(command: UploadImportCommand): Promise<UploadImportResponse> {
    const { request, uploadedBy, idempotencyKey } = command;

    // 1. Pre-check Idempotency-Key before opening an S3 upload when possible.
    if (idempotencyKey !== null) {
      const existing = await this.repo.findByIdempotencyKey(uploadedBy, idempotencyKey);
      if (existing) {
        return this.handleExistingIdempotentJob(request, existing);
      }
    }

    // 2. Reserve an UPLOADING job row (enforcing UNIQUE (uploaded_by, idempotency_key)).
    const jobId = randomUUID();
    const storageKey = `imports/${jobId}/source`;

    const creation = await this.repo.createUploadingJob({
      id: jobId,
      fileName: 'uploading',
      storageKey,
      uploadedBy,
      idempotencyKey,
    });

    if (!creation.created) {
      return this.handleExistingIdempotentJob(request, creation.existing);
    }

    // 3. Stream multipart `file` through SHA-256 + byte cap + magic-byte sniffer -> S3.
    let uploaded: StreamedMultipartResult;
    try {
      uploaded = await streamMultipartUpload({
        request,
        maxFileSize: this.config.maxFileSize,
        storageTarget: {
          storage: this.storage,
          storageKey,
        },
      });
    } catch (err: unknown) {
      await this.deleteObjectOrEnqueueCleanup(jobId, storageKey);
      await this.repo.deleteUploadingJob(jobId).catch(() => undefined);
      throw this.mapUploadError(err);
    }

    // 4. Finalize under advisory lock: duplicate detection OR QUEUED + atomic outbox command.
    try {
      const finalized = await this.repo.finalizeUpload({
        jobId,
        fileName: uploaded.fileName,
        fileSize: uploaded.fileSize,
        checksum: uploaded.checksum,
        storageKey,
      });

      this.logger.log(
        {
          event: finalized.kind === 'duplicate' ? 'import_duplicate_detected' : 'import_queued',
          jobId,
          uploadedBy,
          fileSize: uploaded.fileSize,
          detectedType: uploaded.detectedType,
          ...(finalized.kind === 'duplicate' ? { duplicateOf: finalized.duplicateOf.jobId } : {}),
        },
        UploadImportUseCase.name,
      );

      if (finalized.kind === 'duplicate') {
        return {
          statusCode: 201,
          replayed: false,
          body: toDuplicateWarningDto(finalized.job.id, finalized.duplicateOf),
        };
      }

      return {
        statusCode: 202,
        replayed: false,
        body: toJobStatusDto(finalized.job),
      };
    } catch (err: unknown) {
      // Reconcile persisted job state before deleting S3 source on ambiguous commit errors (P7-17, R-1).
      // Never swallow a reconciliation DB error into null: if state is unknown, leave cleanup to the reaper.
      let persisted: ImportJobRecord | null;
      try {
        persisted = await this.repo.findById(jobId);
      } catch (reconcileErr: unknown) {
        this.logger.warn(
          {
            event: 'upload_finalization_reconciliation_failed',
            jobId,
            errorName: reconcileErr instanceof Error ? reconcileErr.name : typeof reconcileErr,
          },
          UploadImportUseCase.name,
        );
        throw err;
      }

      if (persisted && persisted.status !== 'UPLOADING') {
        this.logger.warn(
          {
            event: 'upload_finalization_reconciled_committed',
            jobId,
            status: persisted.status,
          },
          UploadImportUseCase.name,
        );
        throw err;
      }

      await this.deleteObjectOrEnqueueCleanup(jobId, storageKey);
      await this.repo.deleteUploadingJob(jobId).catch(() => undefined);
      throw err;
    }
  }

  private async deleteObjectOrEnqueueCleanup(jobId: string, storageKey: string): Promise<void> {
    try {
      await this.storage.deleteObject(storageKey);
    } catch (deleteErr: unknown) {
      const errorName = deleteErr instanceof Error ? deleteErr.name : typeof deleteErr;
      this.logger.warn(
        { event: 'upload_cleanup_enqueued', jobId, errorName },
        UploadImportUseCase.name,
      );
      await this.repo
        .enqueueObjectCleanup({ storageKey, jobId, lastError: errorName })
        .catch(() => undefined);
    }
  }

  private async handleExistingIdempotentJob(
    request: Request,
    existing: ImportJobRecord,
  ): Promise<UploadImportResponse> {
    if (existing.status === 'UPLOADING') {
      throw new ConflictException({
        title: 'Request In Progress',
        message: 'An upload with this Idempotency-Key is currently in progress',
      });
    }

    // Hash incoming stream without uploading to S3 to verify payload matches original checksum.
    let hashed: StreamedMultipartResult;
    try {
      hashed = await streamMultipartUpload({
        request,
        maxFileSize: this.config.maxFileSize,
      });
    } catch (err: unknown) {
      throw this.mapUploadError(err);
    }

    if (hashed.checksum !== existing.checksum) {
      throw new UnprocessableEntityException({
        title: 'Idempotency Key Conflict',
        message: 'Idempotency-Key was already used with a different file payload',
      });
    }

    if (existing.status === 'AWAITING_CONFIRMATION' && existing.duplicateOf) {
      const duplicateOf = await this.repo.findDuplicateSummary(existing.duplicateOf);
      if (duplicateOf) {
        return {
          statusCode: 200,
          replayed: true,
          body: toDuplicateWarningDto(existing.id, duplicateOf),
        };
      }
    }

    return {
      statusCode: 200,
      replayed: true,
      body: toJobStatusDto(existing),
    };
  }

  private mapUploadError(err: unknown): Error {
    if (err instanceof FileTooLargeError) {
      return new PayloadTooLargeException({
        title: 'Payload Too Large',
        message: err.message,
      });
    }
    if (err instanceof UnsupportedFileTypeError) {
      return new UnsupportedMediaTypeException({
        title: 'Unsupported Media Type',
        message: err.message,
      });
    }
    if (err instanceof MissingUploadFileError || err instanceof UploadStreamAbortedError) {
      return new BadRequestException({
        title: 'Bad Request',
        message: err.message,
      });
    }
    return err instanceof Error ? err : new Error(String(err));
  }
}
