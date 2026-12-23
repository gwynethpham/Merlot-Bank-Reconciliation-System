import { HeadBucketCommand, type S3Client } from '@aws-sdk/client-s3';
import amqplib from 'amqplib';
import type { MessageBus } from '../messaging/message-bus.port.js';
import type { HealthCheckDetail, HealthIndicator } from './health.types.js';

export interface PostgresQueryable {
  query(sql: string): Promise<unknown>;
}

class HealthCheckTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Health check timed out after ${timeoutMs}ms`);
    this.name = 'HealthCheckTimeoutError';
  }
}

function toSanitizedErrorMessage(error: unknown): string {
  if (error instanceof HealthCheckTimeoutError) {
    return 'Health check timed out';
  }
  return 'Dependency unavailable';
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new HealthCheckTimeoutError(timeoutMs));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export function createPostgresHealthIndicator(
  pool: PostgresQueryable,
  options?: { name?: string; timeoutMs?: number },
): HealthIndicator {
  const name = options?.name ?? 'postgres';
  const timeoutMs = options?.timeoutMs ?? 2000;

  return {
    name,
    async check(): Promise<HealthCheckDetail> {
      try {
        await withTimeout(pool.query('SELECT 1'), timeoutMs);
        return { status: 'up' };
      } catch (error) {
        return { status: 'down', message: toSanitizedErrorMessage(error) };
      }
    },
  };
}

export function createRabbitMqHealthIndicator(
  broker: string | Pick<MessageBus, 'isConnected'>,
  options?: { name?: string; timeoutMs?: number },
): HealthIndicator {
  const name = options?.name ?? 'rabbitmq';
  if (typeof broker !== 'string') {
    return {
      name,
      async check(): Promise<HealthCheckDetail> {
        return broker.isConnected()
          ? { status: 'up' }
          : { status: 'down', message: 'Dependency unavailable' };
      },
    };
  }
  const timeoutMs = options?.timeoutMs ?? 2000;

  return {
    name,
    async check(): Promise<HealthCheckDetail> {
      let timedOut = false;
      let connection: Awaited<ReturnType<typeof amqplib.connect>> | undefined;

      const connectPromise = amqplib.connect(broker, { timeout: timeoutMs }).then((conn) => {
        if (timedOut) {
          void conn.close().catch(() => undefined);
          return undefined;
        }
        connection = conn;
        return conn;
      });

      try {
        await withTimeout(connectPromise, timeoutMs);
        return { status: 'up' };
      } catch (error) {
        timedOut = true;
        void connectPromise.catch(() => undefined);
        return { status: 'down', message: toSanitizedErrorMessage(error) };
      } finally {
        if (connection) {
          await connection.close().catch(() => undefined);
        }
      }
    },
  };
}

export function createS3HealthIndicator(
  client: Pick<S3Client, 'send'>,
  bucket: string,
  options?: { name?: string; timeoutMs?: number },
): HealthIndicator {
  const name = options?.name ?? 's3';
  const timeoutMs = options?.timeoutMs ?? 2000;

  return {
    name,
    async check(): Promise<HealthCheckDetail> {
      try {
        await withTimeout(client.send(new HeadBucketCommand({ Bucket: bucket })), timeoutMs);
        return { status: 'up' };
      } catch (error) {
        return { status: 'down', message: toSanitizedErrorMessage(error) };
      }
    },
  };
}
