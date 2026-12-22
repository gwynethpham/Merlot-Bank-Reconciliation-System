import type { RoutingKey } from '@bankrec/contracts';

export const MESSAGE_BUS_TOKEN = Symbol('MESSAGE_BUS');

export interface PublishMessageInput {
  readonly exchange: string;
  readonly routingKey: RoutingKey | string;
  readonly payload: unknown;
  readonly messageId: string;
  readonly correlationId: string;
  readonly type: RoutingKey | string;
}

export interface IncomingMessage {
  readonly content: Buffer;
  readonly routingKey: string;
  readonly messageId: string | undefined;
  readonly correlationId: string | undefined;
  readonly type: string | undefined;
  readonly deliveryMode: number | undefined;
  readonly redelivered: boolean;
  readonly deliveryCount: number;
  readonly headers: Record<string, unknown>;
  ack(): void;
  nack(requeue?: boolean): void;
}

export interface ConsumeOptions {
  readonly queue: string;
  readonly prefetch?: number;
}

export type MessageHandler = (message: IncomingMessage) => Promise<void>;

export interface MessageBus {
  connect(): Promise<void>;
  assertTopology(): Promise<void>;
  publish(message: PublishMessageInput): Promise<void>;
  consume(options: ConsumeOptions, handler: MessageHandler): Promise<string>;
  cancelConsumer(consumerTag: string): Promise<void>;
  close(): Promise<void>;
  isConnected(): boolean;
}
