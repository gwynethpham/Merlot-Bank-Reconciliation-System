import { ProcessRequestedEnvelopeSchema, QUEUES } from '@bankrec/contracts';
import {
  runWithCorrelationId,
  type IncomingMessage,
  type MessageBus,
  type PinoLogger,
} from '@bankrec/common';
import type { HandleDlqUseCase } from '../../application/handle-dlq.use-case.js';

export class DlqConsumer {
  private consumerTag: string | null = null;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly messageBus: MessageBus,
    private readonly useCase: HandleDlqUseCase,
    private readonly logger?: PinoLogger,
  ) {}

  async start(): Promise<void> {
    if (this.consumerTag !== null) {
      return;
    }
    this.consumerTag = await this.messageBus.consume(
      {
        queue: QUEUES.IMPORT_COMMANDS_DLQ,
        prefetch: 1,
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
    const task = this.processMessage(msg);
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
      this.logger?.error(
        { event: 'dlq_invalid_json', messageId: msg.messageId },
        'Malformed non-JSON message on import.commands.dlq; acking to prevent loop',
      );
      msg.ack();
      return;
    }

    const parsed = ProcessRequestedEnvelopeSchema.safeParse(parsedJson);
    if (!parsed.success) {
      this.logger?.error(
        {
          event: 'dlq_invalid_schema',
          messageId: msg.messageId,
          issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
        },
        'Schema-invalid message on import.commands.dlq; acking to prevent loop',
      );
      msg.ack();
      return;
    }

    const envelope = parsed.data;
    await runWithCorrelationId(envelope.correlationId, () => this.useCase.execute(envelope));
    msg.ack();
  }
}
