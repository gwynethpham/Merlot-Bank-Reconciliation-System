import type { IncomingMessage, MessageBus, PinoLogger } from '@bankrec/common';
import { QUEUES } from '@bankrec/contracts';
import type { ApplyProcessingEventUseCase } from '../../application/apply-processing-event.use-case.js';

export interface EventsConsumerOptions {
  readonly prefetch?: number;
  readonly logger?: PinoLogger;
}

export class EventsConsumer {
  private consumerTag: string | null = null;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly messageBus: MessageBus,
    private readonly useCase: ApplyProcessingEventUseCase,
    private readonly options: EventsConsumerOptions = {},
  ) {}

  async start(): Promise<void> {
    if (this.consumerTag) {
      return;
    }
    this.consumerTag = await this.messageBus.consume(
      {
        queue: QUEUES.IMPORT_EVENTS_IMPORT_SERVICE,
        prefetch: this.options.prefetch ?? 10,
      },
      (message) => {
        const task = this.handleMessage(message).finally(() => {
          this.inFlight.delete(task);
        });
        this.inFlight.add(task);
        return task;
      },
    );
  }

  async stop(): Promise<void> {
    if (this.consumerTag) {
      const tag = this.consumerTag;
      this.consumerTag = null;
      await this.messageBus.cancelConsumer(tag).catch(() => undefined);
    }
    if (this.inFlight.size > 0) {
      await Promise.allSettled([...this.inFlight]);
    }
  }

  private async handleMessage(message: IncomingMessage): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(message.content.toString('utf8'));
    } catch {
      this.options.logger?.warn(
        {
          event: 'events_consumer_invalid_json',
          messageId: message.messageId,
          routingKey: message.routingKey,
        },
        'Dropping unparseable processing event message',
      );
      message.ack();
      return;
    }

    try {
      await this.useCase.execute(parsed);
      message.ack();
    } catch (err: unknown) {
      this.options.logger?.error(
        {
          event: 'events_consumer_error',
          messageId: message.messageId,
          routingKey: message.routingKey,
          errorName: err instanceof Error ? err.name : typeof err,
        },
        'Failed to apply processing event; requeuing for retry',
      );
      message.nack(true);
    }
  }
}
