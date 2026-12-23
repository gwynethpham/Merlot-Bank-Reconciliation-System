import type { MessageBus, OutboxRelay, PinoLogger } from '@bankrec/common';
import type { Pool } from 'pg';
import type { DlqConsumer } from './consumers/dlq.consumer.js';
import type { ProcessCommandConsumer } from './consumers/process-command.consumer.js';

export interface ShutdownFlag {
  shuttingDown: boolean;
}

export interface ShutdownCoordinatorDeps {
  readonly commandConsumer: ProcessCommandConsumer;
  readonly dlqConsumer: DlqConsumer;
  readonly outboxRelay: OutboxRelay;
  readonly messageBus: MessageBus;
  readonly pgPool: Pool;
  readonly shutdownFlag?: ShutdownFlag;
  readonly onDestroyS3?: () => void;
  readonly logger?: PinoLogger;
}

/**
 * Coordinates graceful SIGTERM shutdown per docs/instruction.md §4 & §5.1 rule 8:
 * 1. Marks shutdownFlag.shuttingDown = true so active ProcessImportUseCase stops after current batch
 * 2. Cancels RabbitMQ consumers (no new deliveries; channel stays open for final ack)
 * 3. Waits for in-flight job to commit lease-release + resume command and ack (never nack)
 * 4. Runs one final outbox poll to flush the resume command immediately, then stops relay
 * 5. Closes AMQP connection, PostgreSQL pool, and S3 client
 */
export class ShutdownCoordinator {
  private readonly flag: ShutdownFlag;
  private shutdownPromise: Promise<void> | null = null;

  constructor(private readonly deps: ShutdownCoordinatorDeps) {
    this.flag = deps.shutdownFlag ?? { shuttingDown: false };
  }

  isShuttingDown(): boolean {
    return this.flag.shuttingDown;
  }

  requestShutdown(): void {
    this.flag.shuttingDown = true;
  }

  async shutdown(signal?: string): Promise<void> {
    if (this.shutdownPromise) {
      return this.shutdownPromise;
    }

    this.flag.shuttingDown = true;
    this.shutdownPromise = this.performShutdown(signal);
    return this.shutdownPromise;
  }

  private async performShutdown(signal?: string): Promise<void> {
    this.deps.logger?.info(
      { event: 'graceful_shutdown_started', signal: signal ?? 'manual' },
      'Starting graceful shutdown of processing-service',
    );

    await this.deps.commandConsumer.stopAccepting().catch(() => undefined);
    await this.deps.dlqConsumer.stopAccepting().catch(() => undefined);

    await Promise.all([
      this.deps.commandConsumer.waitForInFlight(),
      this.deps.dlqConsumer.waitForInFlight(),
    ]);

    // Flush any resume/terminal outbox rows written during shutdown drain.
    await this.deps.outboxRelay.stop();
    if (this.deps.messageBus.isConnected()) {
      await this.deps.outboxRelay.pollOnce().catch((err: unknown) => {
        this.deps.logger?.warn(
          { event: 'shutdown_final_outbox_flush_failed', err },
          'Final outbox flush during shutdown failed; resume row remains safely in ledger.outbox',
        );
      });
    }

    await this.deps.messageBus.close().catch(() => undefined);
    this.deps.onDestroyS3?.();
    await this.deps.pgPool.end().catch(() => undefined);

    this.deps.logger?.info(
      { event: 'graceful_shutdown_completed' },
      'Graceful shutdown of processing-service completed',
    );
  }
}
