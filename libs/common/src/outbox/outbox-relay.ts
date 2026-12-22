import type { Pool } from 'pg';
import type { Logger } from 'pino';
import type { MessageBus } from '../messaging/message-bus.port.js';
import { resolveExchangeForRoutingKey } from '../messaging/topology.js';

export type OutboxSchema = 'ledger' | 'import';

const ALLOWED_OUTBOX_SCHEMAS: ReadonlySet<string> = new Set<OutboxSchema>(['ledger', 'import']);

export interface OutboxRelayOptions {
  readonly schema: OutboxSchema;
  readonly pool: Pool;
  readonly messageBus: MessageBus;
  readonly pollIntervalMs?: number;
  readonly batchSize?: number;
  readonly logger?: Logger;
}

interface OutboxRow {
  readonly id: string;
  readonly routing_key: string;
  readonly payload: Record<string, unknown>;
  readonly created_at: Date;
}

/**
 * Shared PostgreSQL outbox relay parameterized by schema ('ledger' | 'import').
 * Uses SELECT ... FOR UPDATE SKIP LOCKED so multiple replicas safely publish in parallel,
 * awaits RabbitMQ publisher confirms, and updates published_at atomically.
 */
export class OutboxRelay {
  private readonly schema: OutboxSchema;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private inFlightPoll: Promise<number> | null = null;

  constructor(private readonly options: OutboxRelayOptions) {
    if (!ALLOWED_OUTBOX_SCHEMAS.has(options.schema)) {
      throw new RangeError(`Unsupported outbox schema: ${String(options.schema)}`);
    }
    this.schema = options.schema;
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.batchSize = options.batchSize ?? 50;
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.scheduleNext(0);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.inFlightPoll) {
      await this.inFlightPoll.catch(() => undefined);
    }
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.inFlightPoll = this.pollOnce()
        .catch((err: unknown) => {
          this.options.logger?.error(
            { event: 'outbox_poll_error', schema: this.schema, err },
            'Outbox poll cycle failed',
          );
          return 0;
        })
        .finally(() => {
          this.inFlightPoll = null;
        });

      void this.inFlightPoll.then((publishedCount) => {
        // Immediately drain if the batch was full; otherwise wait pollIntervalMs.
        const nextDelay = publishedCount >= this.batchSize ? 0 : this.pollIntervalMs;
        this.scheduleNext(nextDelay);
      });
    }, delayMs);
    this.timer.unref();
  }

  /**
   * Executes one SKIP LOCKED poll-and-publish cycle.
   * Returns the number of rows published and marked published_at.
   */
  async pollOnce(): Promise<number> {
    const client = await this.options.pool.connect();
    const publishedIds: string[] = [];
    let publishError: unknown = null;
    let committed = false;

    try {
      await client.query('BEGIN');

      const result = await client.query<OutboxRow>(
        `SELECT id, routing_key, payload, created_at
           FROM ${this.schema}.outbox
          WHERE published_at IS NULL
          ORDER BY created_at ASC
          LIMIT $1
          FOR UPDATE SKIP LOCKED`,
        [this.batchSize],
      );

      if (result.rows.length === 0) {
        await client.query('COMMIT');
        committed = true;
        return 0;
      }

      for (const row of result.rows) {
        try {
          const exchange = resolveExchangeForRoutingKey(row.routing_key);
          const payload = row.payload;
          const correlationId =
            typeof payload['correlationId'] === 'string' && payload['correlationId'].length > 0
              ? payload['correlationId']
              : row.id;

          await this.options.messageBus.publish({
            exchange,
            routingKey: row.routing_key,
            payload,
            messageId: row.id,
            correlationId,
            type: row.routing_key,
          });
          publishedIds.push(row.id);
        } catch (err: unknown) {
          publishError = err;
          break;
        }
      }

      if (publishedIds.length > 0) {
        await client.query(
          `UPDATE ${this.schema}.outbox
              SET published_at = now()
            WHERE id = ANY($1::uuid[])`,
          [publishedIds],
        );
      }

      await client.query('COMMIT');
      committed = true;

      if (publishError !== null) {
        throw publishError;
      }
      return publishedIds.length;
    } catch (err: unknown) {
      if (!committed) {
        await client.query('ROLLBACK').catch(() => undefined);
      }
      throw err;
    } finally {
      client.release();
    }
  }
}
