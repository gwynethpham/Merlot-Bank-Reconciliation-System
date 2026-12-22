import amqp, {
  type Channel,
  type ChannelModel,
  type ConfirmChannel,
  type ConsumeMessage,
} from 'amqplib';
import type { Logger } from 'pino';
import type {
  ConsumeOptions,
  IncomingMessage,
  MessageBus,
  MessageHandler,
  PublishMessageInput,
} from './message-bus.port.js';
import { assertBankRecTopology } from './topology.js';

export interface AmqpMessageBusOptions {
  readonly url: string;
  readonly logger?: Logger;
  readonly reconnectDelayMs?: number;
}

interface ActiveConsumer {
  readonly channel: Channel;
  readonly consumerTag: string;
  canceled: boolean;
}

function extractDeliveryCount(msg: ConsumeMessage): number {
  const headers = msg.properties.headers as Record<string, unknown> | undefined;
  const raw = headers?.['x-delivery-count'];
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.trunc(raw);
  }
  return 0;
}

export class AmqpMessageBusAdapter implements MessageBus {
  private connection: ChannelModel | null = null;
  private confirmChannel: ConfirmChannel | null = null;
  private readonly consumers = new Map<string, ActiveConsumer>();
  private closing = false;
  private connectPromise: Promise<void> | null = null;

  constructor(private readonly options: AmqpMessageBusOptions) {}

  isConnected(): boolean {
    return this.connection !== null && this.confirmChannel !== null && !this.closing;
  }

  async connect(): Promise<void> {
    if (this.isConnected()) {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.closing = false;
    this.connectPromise = this.openConnection().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private async openConnection(): Promise<void> {
    const conn = await amqp.connect(this.options.url);
    conn.on('error', (err: Error) => {
      this.options.logger?.error({ event: 'amqp_connection_error', err }, 'AMQP connection error');
    });
    conn.on('close', () => {
      this.connection = null;
      this.confirmChannel = null;
      if (!this.closing) {
        this.options.logger?.warn({ event: 'amqp_connection_closed' }, 'AMQP connection closed');
      }
    });

    const confirmChannel = await conn.createConfirmChannel();
    confirmChannel.on('error', (err: Error) => {
      this.options.logger?.error(
        { event: 'amqp_confirm_channel_error', err },
        'AMQP confirm channel error',
      );
    });
    confirmChannel.on('close', () => {
      if (this.confirmChannel === confirmChannel) {
        this.confirmChannel = null;
      }
    });

    this.connection = conn;
    this.confirmChannel = confirmChannel;
  }

  async assertTopology(): Promise<void> {
    await this.connect();
    if (!this.connection) {
      throw new Error('AMQP connection is not established');
    }
    const channel = await this.connection.createChannel();
    channel.on('error', (err: Error) => {
      this.options.logger?.error(
        { event: 'amqp_topology_channel_error', err },
        'AMQP topology channel error',
      );
    });
    try {
      await assertBankRecTopology(channel);
    } finally {
      await channel.close().catch(() => undefined);
    }
  }

  async publish(message: PublishMessageInput): Promise<void> {
    await this.connect();
    const channel = this.confirmChannel;
    if (!channel) {
      throw new Error('AMQP confirm channel is not available');
    }

    const body = Buffer.from(JSON.stringify(message.payload), 'utf8');
    await new Promise<void>((resolve, reject) => {
      channel.publish(
        message.exchange,
        message.routingKey,
        body,
        {
          persistent: true,
          deliveryMode: 2,
          contentType: 'application/json',
          messageId: message.messageId,
          correlationId: message.correlationId,
          type: message.type,
        },
        (err: unknown) => {
          if (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
            return;
          }
          resolve();
        },
      );
    });
  }

  async consume(options: ConsumeOptions, handler: MessageHandler): Promise<string> {
    await this.connect();
    if (!this.connection) {
      throw new Error('AMQP connection is not established');
    }

    const channel = await this.connection.createChannel();
    channel.on('error', (err: Error) => {
      this.options.logger?.error(
        { event: 'amqp_consumer_channel_error', queue: options.queue, err },
        'AMQP consumer channel error',
      );
    });

    const prefetch = options.prefetch ?? 1;
    await channel.prefetch(prefetch);

    const { consumerTag } = await channel.consume(
      options.queue,
      (rawMsg: ConsumeMessage | null) => {
        if (!rawMsg) {
          return;
        }
        let settled = false;
        const incoming: IncomingMessage = {
          content: rawMsg.content,
          routingKey: rawMsg.fields.routingKey,
          messageId: rawMsg.properties.messageId as string | undefined,
          correlationId: rawMsg.properties.correlationId as string | undefined,
          type: rawMsg.properties.type as string | undefined,
          deliveryMode: rawMsg.properties.deliveryMode as number | undefined,
          redelivered: rawMsg.fields.redelivered,
          deliveryCount: extractDeliveryCount(rawMsg),
          headers: (rawMsg.properties.headers as Record<string, unknown> | undefined) ?? {},
          ack: () => {
            if (settled) {
              return;
            }
            settled = true;
            channel.ack(rawMsg);
          },
          nack: (requeue = true) => {
            if (settled) {
              return;
            }
            settled = true;
            channel.nack(rawMsg, false, requeue);
          },
        };

        void handler(incoming).catch((err: unknown) => {
          this.options.logger?.error(
            {
              event: 'amqp_consumer_unhandled_error',
              queue: options.queue,
              messageId: incoming.messageId,
              correlationId: incoming.correlationId,
              err,
            },
            'Unhandled error in AMQP message handler',
          );
          if (!settled) {
            incoming.nack(true);
          }
        });
      },
      { noAck: false },
    );

    this.consumers.set(consumerTag, { channel, consumerTag, canceled: false });
    return consumerTag;
  }

  async cancelConsumer(consumerTag: string): Promise<void> {
    const entry = this.consumers.get(consumerTag);
    if (!entry || entry.canceled) {
      return;
    }
    entry.canceled = true;
    await entry.channel.cancel(consumerTag).catch(() => undefined);
  }

  async close(): Promise<void> {
    this.closing = true;
    for (const [tag, entry] of this.consumers.entries()) {
      if (!entry.canceled) {
        entry.canceled = true;
        await entry.channel.cancel(tag).catch(() => undefined);
      }
      await entry.channel.close().catch(() => undefined);
    }
    this.consumers.clear();

    if (this.confirmChannel) {
      const ch = this.confirmChannel;
      this.confirmChannel = null;
      await ch.close().catch(() => undefined);
    }

    if (this.connection) {
      const conn = this.connection;
      this.connection = null;
      await conn.close().catch(() => undefined);
    }
  }
}
