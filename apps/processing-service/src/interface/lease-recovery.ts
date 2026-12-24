import { type PinoLogger } from '@bankrec/common';
import { type PostgresProcessingJobRepository } from '../infrastructure/postgres/processing-job.repository.js';

export interface LeaseRecoveryConfig {
  readonly intervalMs: number;
  readonly minimumRepublishMs: number;
  readonly batchSize: number;
}

export class LeaseRecovery {
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;
  private afterJobId: string | null = null;

  constructor(
    private readonly repository: Pick<PostgresProcessingJobRepository, 'recoverAbandonedJobs'>,
    private readonly config: LeaseRecoveryConfig,
    private readonly logger?: PinoLogger,
  ) {}

  start(): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => this.tick(), this.config.intervalMs);
    this.timer.unref();
    this.tick();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  private tick(): void {
    if (this.inFlight) {
      return;
    }
    this.inFlight = this.sweep()
      .catch((error: unknown) => {
        this.logger?.warn(
          {
            event: 'lease_recovery_failed',
            errorName: error instanceof Error ? error.name : typeof error,
          },
          'Failed recovering abandoned processing leases',
        );
      })
      .finally(() => {
        this.inFlight = undefined;
      });
  }

  private async sweep(): Promise<void> {
    const { nextAfterJobId, enqueued } = await this.repository.recoverAbandonedJobs(
      this.afterJobId,
      this.config.batchSize,
      this.config.minimumRepublishMs,
    );
    this.afterJobId = nextAfterJobId;
    if (enqueued > 0) {
      this.logger?.info(
        { event: 'leases_recovered', enqueued },
        'Enqueued processing resume commands',
      );
    }
  }
}
