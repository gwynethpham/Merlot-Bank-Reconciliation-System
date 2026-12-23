import type { PinoLogger } from '@bankrec/common';
import type { ImportJobRepositoryPort } from '../../application/ports/import-job.repository.port.js';
import type { ObjectStoragePort } from '../../application/ports/object-storage.port.js';

export interface ImportReaperOptions {
  readonly uploadTimeoutMs: number;
  readonly idempotencyTtlMs: number;
  readonly intervalMs: number;
  readonly batchLimit?: number;
  readonly cleanupRetryBaseMs?: number;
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
  private readonly cleanupRetryBaseMs: number;

  constructor(
    private readonly repo: ImportJobRepositoryPort,
    private readonly storage: ObjectStoragePort,
    private readonly options: ImportReaperOptions,
  ) {
    this.batchLimit = options.batchLimit ?? 100;
    this.cleanupRetryBaseMs = options.cleanupRetryBaseMs ?? 1000;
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

      const pendingCleanups = await this.repo.claimPendingObjectCleanups(this.batchLimit);
      let deletedObjectsCount = 0;
      for (const cleanup of pendingCleanups) {
        try {
          await this.storage.deleteObject(cleanup.storageKey);
          await this.repo.completeObjectCleanup(cleanup.storageKey);
          deletedObjectsCount += 1;
        } catch (err: unknown) {
          const errorName = err instanceof Error ? err.name : typeof err;
          const backoffMs = Math.min(
            300_000,
            this.cleanupRetryBaseMs * 2 ** Math.min(cleanup.attempts, 8),
          );
          await this.repo
            .rescheduleObjectCleanup({
              storageKey: cleanup.storageKey,
              errorName,
              backoffMs,
            })
            .catch(() => undefined);
          this.options.logger?.warn(
            {
              event: 'reaper_s3_delete_failed',
              jobId: cleanup.jobId,
              attempts: cleanup.attempts + 1,
              backoffMs,
              errorName,
            },
            'Failed to delete partial S3 object; rescheduled durable cleanup retry',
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
