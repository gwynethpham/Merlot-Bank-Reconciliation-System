import { randomUUID } from 'node:crypto';
import { ProcessRequestedEnvelopeSchema, QUEUES } from '@bankrec/contracts';
import {
  runWithCorrelationId,
  type IncomingMessage,
  type MessageBus,
  type PinoLogger,
} from '@bankrec/common';
import type { ProcessImportUseCase } from '../../application/process-import.use-case.js';

export interface ProcessCommandConsumerOptions {
  readonly workerId: string;
  readonly prefetch: number;
  readonly shouldStop: () => boolean;
  readonly logger?: PinoLogger;
}

export class ProcessCommandConsumer {
  private consumerTag: string | null = null;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly messageBus: MessageBus,
    private readonly useCase: ProcessImportUseCase,
    private readonly options: ProcessCommandConsumerOptions,
  ) {}

  async start(): Promise<void> {
    if (this.consumerTag !== null) {
      return;
    }
    this.consumerTag = await this.messageBus.consume(
      {
        queue: QUEUES.IMPORT_COMMANDS,
        prefetch: this.options.prefetch,
      },
      (msg) => this.handleMessage(msg),
    );
  }

  async stopAccepting(): Promise<void> {
    if (this.consumerTag !== null) {
      const tag = this.consumerTag;
      this.consumerTag = null;
      await this.messageBus.cancelConsumer(tag);
    }
  }

  async waitForInFlight(): Promise<void> {
    if (this.inFlight.size > 0) {
      await Promise.allSettled([...this.inFlight]);
    }
  }

  private async handleMessage(msg: IncomingMessage): Promise<void> {
    const task = this.processMessage(msg).catch((error: unknown) => {
      if (!this.options.shouldStop()) {
        throw error;
      }
      this.options.logger?.warn(
        {
          event: 'shutdown_delivery_unsettled',
          messageId: msg.messageId,
          errorName: error instanceof Error ? error.name : typeof error,
        },
        'Leaving delivery unacknowledged for broker recovery during shutdown',
      );
    });
    this.inFlight.add(task);
    try {
      await task;
    } finally {
      this.inFlight.delete(task);
    }
  }

  private async processMessage(msg: IncomingMessage): Promise<void> {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(msg.content.toString('utf8'));
    } catch {
      this.options.logger?.error(
        { event: 'command_invalid_json', messageId: msg.messageId },
        'Received non-JSON payload on import.commands.q; dead-lettering',
      );
      if (!this.options.shouldStop()) {
        msg.nack(false);
      }
      return;
    }

    const parsed = ProcessRequestedEnvelopeSchema.safeParse(parsedJson);
    if (!parsed.success) {
      this.options.logger?.error(
        {
          event: 'command_invalid_schema',
          messageId: msg.messageId,
          issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
        },
        'Received schema-invalid command on import.commands.q; dead-lettering',
      );
      if (!this.options.shouldStop()) {
        msg.nack(false);
      }
      return;
    }

    const envelope = parsed.data;
    const disposition = await runWithCorrelationId(envelope.correlationId, () =>
      this.useCase.execute(envelope, {
        workerId: `${this.options.workerId}:${randomUUID()}`,
        shouldStop: this.options.shouldStop,
      }),
    );

    if (disposition === 'ACK') {
      msg.ack();
    } else if (!this.options.shouldStop()) {
      msg.nack(true);
    }
  }
}
