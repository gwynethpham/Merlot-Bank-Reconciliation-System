import { randomUUID } from 'node:crypto';
import amqp, {
  type Channel,
  type ChannelModel,
  type ConfirmChannel,
  type ConsumeMessage,
  type RecoveringChannelModel,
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

interface ConsumerChannel {
  readonly connection: ChannelModel;
  readonly channel: Channel;
  tag: string | null;
  open: boolean;
}

interface ConsumerRegistration {
  readonly options: ConsumeOptions;
  readonly handler: MessageHandler;
  binding: ConsumerChannel | null;
  installing: { connection: ChannelModel; task: Promise<void> } | null;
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
  private recovery: RecoveringChannelModel | null = null;
  private connection: ChannelModel | null = null;
  private connectionReady = false;
  private confirmChannel: ConfirmChannel | null = null;
  private readonly consumers = new Map<string, ConsumerRegistration>();
  private topologyRequested = false;
  private connectPromise: Promise<void> | null = null;
  private closePromise: Promise<void> | null = null;
  private channelRecoveryTimer: NodeJS.Timeout | null = null;
  private recoveringChannels = false;

  constructor(private readonly options: AmqpMessageBusOptions) {}

  isConnected(): boolean {
    return this.closePromise === null && this.connectionReady && !this.hasMissingChannels();
  }

  private hasMissingChannels(): boolean {
    return (
      this.confirmChannel === null ||
      [...this.consumers.values()].some(
        (registration) =>
          !registration.canceled && !this.isConsumerBound(registration, this.connection),
      )
    );
  }

  private isConsumerBound(
    registration: ConsumerRegistration,
    connection: ChannelModel | null,
  ): boolean {
    const binding = registration.binding;
    return !!binding && binding.open && binding.tag !== null && binding.connection === connection;
  }

  async connect(): Promise<void> {
    if (this.closePromise) {
      throw new Error('AMQP adapter is closed');
    }
    if (this.connectionReady) {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }
    if (this.recovery) {
      throw new Error('AMQP connection is recovering');
    }

    this.connectPromise = this.openRecoveringConnection().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private async openRecoveringConnection(): Promise<void> {
    const reconnectDelayMs = this.options.reconnectDelayMs ?? 1000;
    const recovery = await amqp.connect(this.options.url, {
      timeout: 5000,
      recovery: {
        waitForConnect: false,
        initialMaxRetries: 0,
        initialDelay: reconnectDelayMs,
        maxDelay: Math.max(reconnectDelayMs, 5000),
        setup: (connection: ChannelModel) => this.setupConnection(connection),
      },
    });
    if (this.closePromise) {
      await recovery.close();
      throw new Error('AMQP adapter is closed');
    }

    this.recovery = recovery;
    recovery.on('error', (err: Error) => {
      this.options.logger?.error({ event: 'amqp_connection_error', err }, 'AMQP connection error');
    });
    recovery.on('connect-failed', (err: Error) => {
      this.options.logger?.warn({ event: 'amqp_connect_failed', err }, 'AMQP connection failed');
    });
    recovery.on('disconnect', () => {
      this.options.logger?.warn({ event: 'amqp_connection_closed' }, 'AMQP connection closed');
    });
    recovery.on('connect', (connection: ChannelModel) => {
      if (this.connection === connection) {
        this.connectionReady = true;
        this.scheduleChannelRecovery();
      }
    });

    try {
      await recovery.waitForConnect();
    } catch (err: unknown) {
      this.recovery = null;
      await recovery.close();
      throw err;
    }
  }

  private async setupConnection(connection: ChannelModel): Promise<void> {
    this.connection = connection;
    this.connectionReady = false;
    connection.on('close', () => {
      if (this.connection === connection) {
        this.connection = null;
        this.connectionReady = false;
        this.confirmChannel = null;
      }
    });
    await this.restoreChannels(connection);
  }

  private async restoreChannels(connection: ChannelModel): Promise<void> {
    if (this.topologyRequested) {
      await this.declareTopology(connection);
    }
    if (!this.confirmChannel) {
      await this.openConfirmChannel(connection);
    }
    for (const registration of this.consumers.values()) {
      if (this.connection !== connection || this.closePromise) {
        return;
      }
      if (!registration.canceled && !this.isConsumerBound(registration, connection)) {
        await this.installConsumer(registration, connection);
      }
    }
  }

  private async openConfirmChannel(connection: ChannelModel): Promise<void> {
    const channel = await connection.createConfirmChannel();
    channel.on('error', (err: Error) => {
      this.options.logger?.error(
        { event: 'amqp_confirm_channel_error', err },
        'AMQP confirm channel error',
      );
    });
    channel.on('close', () => {
      if (this.confirmChannel === channel) {
        this.confirmChannel = null;
        this.scheduleChannelRecovery();
      }
    });
    if (this.connection !== connection || this.closePromise) {
      await this.closeChannel(channel);
      return;
    }
    this.confirmChannel = channel;
  }

  private scheduleChannelRecovery(): void {
    if (
      this.closePromise ||
      !this.connectionReady ||
      this.channelRecoveryTimer ||
      this.recoveringChannels ||
      !this.hasMissingChannels()
    ) {
      return;
    }

    this.channelRecoveryTimer = setTimeout(() => {
      this.channelRecoveryTimer = null;
      const connection = this.connection;
      if (connection && !this.closePromise && this.connectionReady) {
        this.recoveringChannels = true;
        void this.restoreChannels(connection)
          .catch((err: unknown) => {
            this.options.logger?.warn(
              { event: 'amqp_channel_recovery_failed', err },
              'AMQP channel recovery failed',
            );
          })
          .finally(() => {
            this.recoveringChannels = false;
            this.scheduleChannelRecovery();
          });
      }
    }, this.options.reconnectDelayMs ?? 1000);
    this.channelRecoveryTimer.unref();
  }

  async assertTopology(): Promise<void> {
    await this.connect();
    const connection = this.connection;
    if (!connection || this.closePromise) {
      throw new Error('AMQP connection is not established');
    }
    await this.declareTopology(connection);
    this.topologyRequested = true;
  }

  private async declareTopology(connection: ChannelModel): Promise<void> {
    const channel = await connection.createChannel();
    channel.on('error', (err: Error) => {
      this.options.logger?.error(
        { event: 'amqp_topology_channel_error', err },
        'AMQP topology channel error',
      );
    });
    try {
      await assertBankRecTopology(channel);
    } finally {
      await this.closeChannel(channel);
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
    const connection = this.connection;
    if (!connection || this.closePromise) {
      throw new Error('AMQP connection is not established');
    }

    // Callers cancel by logical ID even after RabbitMQ assigns a new tag on reconnect.
    const id = randomUUID();
    const registration: ConsumerRegistration = {
      options,
      handler,
      binding: null,
      installing: null,
      canceled: false,
    };
    this.consumers.set(id, registration);
    try {
      await this.installConsumer(registration, connection);
    } catch (err: unknown) {
      this.consumers.delete(id);
      throw err;
    }
    return id;
  }

  private installConsumer(
    registration: ConsumerRegistration,
    connection: ChannelModel,
  ): Promise<void> {
    if (registration.installing?.connection === connection) {
      return registration.installing.task;
    }
    const task = this.openConsumerChannel(registration, connection).finally(() => {
      if (registration.installing?.task === task) {
        registration.installing = null;
      }
    });
    registration.installing = { connection, task };
    return task;
  }

  private async openConsumerChannel(
    registration: ConsumerRegistration,
    connection: ChannelModel,
  ): Promise<void> {
    const { options } = registration;
    const channel = await connection.createChannel();
    const binding: ConsumerChannel = { connection, channel, tag: null, open: true };
    channel.on('error', (err: Error) => {
      this.options.logger?.error(
        { event: 'amqp_consumer_channel_error', queue: options.queue, err },
        'AMQP consumer channel error',
      );
    });
    channel.on('close', () => {
      binding.open = false;
      if (registration.binding === binding) {
        registration.binding = null;
        this.scheduleChannelRecovery();
      }
    });

    if (registration.canceled || this.closePromise || this.connection !== connection) {
      await this.closeChannel(channel);
      return;
    }
    registration.binding = binding;
    try {
      await channel.prefetch(options.prefetch ?? 1);
      const result = await channel.consume(
        options.queue,
        (message) => this.receiveDelivery(registration, binding, message),
        { noAck: false },
      );
      binding.tag = result.consumerTag;
    } catch (err: unknown) {
      await this.closeChannel(channel);
      throw err;
    }
  }

  private receiveDelivery(
    registration: ConsumerRegistration,
    binding: ConsumerChannel,
    raw: ConsumeMessage | null,
  ): void {
    if (!raw) {
      // A broker-side cancel ends the subscription. Closing its channel releases unacked deliveries.
      binding.open = false;
      this.scheduleChannelRecovery();
      void this.closeChannel(binding.channel);
      return;
    }

    let settled = false;
    const settle = (operation: () => void): void => {
      if (settled || !binding.open || this.connection !== binding.connection) {
        return;
      }
      settled = true;
      try {
        operation();
      } catch (err: unknown) {
        this.options.logger?.warn(
          { event: 'amqp_delivery_settlement_failed', queue: registration.options.queue, err },
          'AMQP delivery settlement failed',
        );
      }
    };
    const incoming: IncomingMessage = {
      content: raw.content,
      routingKey: raw.fields.routingKey,
      messageId: raw.properties.messageId,
      correlationId: raw.properties.correlationId,
      type: raw.properties.type,
      deliveryMode: raw.properties.deliveryMode,
      redelivered: raw.fields.redelivered,
      deliveryCount: extractDeliveryCount(raw),
      headers: (raw.properties.headers as Record<string, unknown> | undefined) ?? {},
      ack: () => settle(() => binding.channel.ack(raw)),
      nack: (requeue = true) => settle(() => binding.channel.nack(raw, false, requeue)),
    };

    void Promise.resolve()
      .then(() => registration.handler(incoming))
      .catch((err: unknown) => {
        this.options.logger?.error(
          {
            event: 'amqp_consumer_unhandled_error',
            queue: registration.options.queue,
            messageId: incoming.messageId,
            correlationId: incoming.correlationId,
            err,
          },
          'Unhandled error in AMQP message handler',
        );
        if (!registration.canceled) {
          incoming.nack(true);
        }
      });
  }

  async cancelConsumer(id: string): Promise<void> {
    const registration = this.consumers.get(id);
    if (!registration || registration.canceled) {
      return;
    }
    registration.canceled = true;
    this.consumers.delete(id);

    try {
      // A reconnect may already be registering this consumer. Let it finish before draining.
      await registration.installing?.task;
      const binding = registration.binding;
      if (binding?.open && binding.tag !== null) {
        await binding.channel.cancel(binding.tag);
      }
    } catch (err: unknown) {
      this.options.logger?.warn(
        { event: 'amqp_consumer_cancel_failed', queue: registration.options.queue, err },
        'AMQP consumer cancel failed',
      );
      if (registration.binding?.open) {
        registration.binding.open = false;
        await this.closeChannel(registration.binding.channel);
      }
    }
  }

  private async closeChannel(channel: Channel): Promise<void> {
    try {
      await channel.close();
    } catch (err: unknown) {
      this.options.logger?.debug(
        { event: 'amqp_channel_close_failed', err },
        'AMQP channel closed',
      );
    }
  }

  async close(): Promise<void> {
    this.closePromise ??= this.closeConnection();
    return this.closePromise;
  }

  private async closeConnection(): Promise<void> {
    this.connectionReady = false;
    if (this.channelRecoveryTimer) {
      clearTimeout(this.channelRecoveryTimer);
      this.channelRecoveryTimer = null;
    }
    for (const registration of this.consumers.values()) {
      registration.canceled = true;
    }
    this.consumers.clear();
    const recovery = this.recovery;
    this.connection = null;
    this.confirmChannel = null;
    if (recovery) {
      await recovery.close();
    }
  }
}
