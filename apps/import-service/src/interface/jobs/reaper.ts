import type { PinoLogger } from '@bankrec/common';
import type { ImportJobRepositoryPort } from '../../application/ports/import-job.repository.port.js';
import type { ObjectStoragePort } from '../../application/ports/object-storage.port.js';

export interface ImportReaperOptions {
  readonly uploadTimeoutMs: number;
  readonly idempotencyTtlMs: number;
  readonly intervalMs: number;
  readonly batchLimit?: number;
  readonly logger?: PinoLogger;
}

export interface ReaperSweepResult {
  readonly lockAcquired: boolean;
  readonly reapedUploadingCount: number;
  readonly deletedObjectsCount: number;
  readonly expiredIdempotencyKeysCount: number;
}

/**
 * Periodically cleans up abandoned UPLOADING jobs (marking them FAILED with UPLOAD_ABORTED
 * and deleting partial S3 objects) and clears idempotency_key values older than 24 h.
 * Multi-replica safe via PostgreSQL advisory lock + FOR UPDATE SKIP LOCKED.
 */
export class ImportReaperJob {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private inFlight: Promise<ReaperSweepResult> | null = null;
  private readonly batchLimit: number;

  constructor(
    private readonly repo: ImportJobRepositoryPort,
    private readonly storage: ObjectStoragePort,
    private readonly options: ImportReaperOptions,
  ) {
    this.batchLimit = options.batchLimit ?? 100;
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.scheduleNext(this.options.intervalMs);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.inFlight) {
      await this.inFlight.catch(() => undefined);
    }
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.inFlight = this.runOnce()
        .catch((err: unknown) => {
          this.options.logger?.error(
            {
              event: 'import_reaper_sweep_failed',
              errorName: err instanceof Error ? err.name : typeof err,
            },
            'Import reaper sweep failed',
          );
          return {
            lockAcquired: false,
            reapedUploadingCount: 0,
            deletedObjectsCount: 0,
            expiredIdempotencyKeysCount: 0,
          };
        })
        .finally(() => {
          this.inFlight = null;
        });

      void this.inFlight.then(() => {
        this.scheduleNext(this.options.intervalMs);
      });
    }, delayMs);
    this.timer.unref();
  }

  async runOnce(): Promise<ReaperSweepResult> {
    const locked = await this.repo.withReaperLock(async () => {
      const staleJobs = await this.repo.reapStaleUploadingJobs(
        this.options.uploadTimeoutMs,
        this.batchLimit,
      );

      let deletedObjectsCount = 0;
      for (const stale of staleJobs) {
        try {
          await this.storage.deleteObject(stale.storageKey);
          deletedObjectsCount += 1;
        } catch (err: unknown) {
          this.options.logger?.warn(
            {
              event: 'reaper_s3_delete_failed',
              jobId: stale.id,
              errorName: err instanceof Error ? err.name : typeof err,
            },
            'Failed to delete partial S3 object for reaped upload',
          );
        }
      }

      const expiredIdempotencyKeysCount = await this.repo.expireIdempotencyKeys(
        this.options.idempotencyTtlMs,
      );

      if (staleJobs.length > 0 || expiredIdempotencyKeysCount > 0) {
        this.options.logger?.info(
          {
            event: 'import_reaper_sweep_completed',
            reapedUploadingCount: staleJobs.length,
            deletedObjectsCount,
            expiredIdempotencyKeysCount,
          },
          'Import reaper sweep completed',
        );
      }

      return {
        lockAcquired: true,
        reapedUploadingCount: staleJobs.length,
        deletedObjectsCount,
        expiredIdempotencyKeysCount,
      };
    });

    if (!locked.acquired || !locked.result) {
      return {
        lockAcquired: false,
        reapedUploadingCount: 0,
        deletedObjectsCount: 0,
        expiredIdempotencyKeysCount: 0,
      };
    }

    return locked.result;
  }
}
