import type { Pool } from 'pg';

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

export interface PerClientRateLimiterOptions {
  readonly maxRequests: number;
  readonly windowMs: number;
  readonly now?: () => number;
}

export interface UploadRateLimiterPort {
  consume(clientId: string): RateLimitDecision | Promise<RateLimitDecision>;
}

/**
 * In-memory per-client sliding-window rate limiter keyed by OAuth2 client_id (uploaded_by).
 * Suitable for single-instance unit tests and standalone helpers.
 */
export class PerClientRateLimiter implements UploadRateLimiterPort {
  private readonly timestampsByClient = new Map<string, number[]>();
  private readonly now: () => number;

  constructor(private readonly options: PerClientRateLimiterOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  consume(clientId: string): RateLimitDecision {
    const current = this.now();
    const cutoff = current - this.options.windowMs;
    const existing = this.timestampsByClient.get(clientId) ?? [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= this.options.maxRequests) {
      const oldest = active[0] ?? current;
      const retryAfterMs = Math.max(1000, oldest + this.options.windowMs - current);
      this.timestampsByClient.set(clientId, active);
      return {
        allowed: false,
        limit: this.options.maxRequests,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    active.push(current);
    this.timestampsByClient.set(clientId, active);
    this.pruneIfNeeded(cutoff);

    return {
      allowed: true,
      limit: this.options.maxRequests,
      remaining: Math.max(0, this.options.maxRequests - active.length),
      retryAfterSeconds: 0,
    };
  }

  reset(): void {
    this.timestampsByClient.clear();
  }

  private pruneIfNeeded(cutoff: number): void {
    if (this.timestampsByClient.size <= 1000) {
      return;
    }
    for (const [key, list] of this.timestampsByClient.entries()) {
      const filtered = list.filter((ts) => ts > cutoff);
      if (filtered.length === 0) {
        this.timestampsByClient.delete(key);
      } else {
        this.timestampsByClient.set(key, filtered);
      }
    }
  }
}

/**
 * PostgreSQL-backed shared per-client fixed-window rate limiter (import.upload_rate_limits).
 * Coordinates upload quotas consistently across multiple import-service replicas (P7-15).
 */
export class PostgresPerClientRateLimiter implements UploadRateLimiterPort {
  private readonly now: () => number;
  private pruneCounter = 0;

  constructor(
    private readonly pool: Pool,
    private readonly options: PerClientRateLimiterOptions,
  ) {
    this.now = options.now ?? (() => Date.now());
  }

  async consume(clientId: string): Promise<RateLimitDecision> {
    const currentMs = this.now();
    const windowMs = this.options.windowMs;
    const windowStartMs = Math.floor(currentMs / windowMs) * windowMs;
    const windowEndMs = windowStartMs + windowMs;
    const windowStart = new Date(windowStartMs);
    const expiresAt = new Date(windowEndMs + windowMs);

    const res = await this.pool.query<{ request_count: number }>(
      `INSERT INTO import.upload_rate_limits (client_id, window_start, request_count, expires_at)
       VALUES ($1, $2, 1, $3)
       ON CONFLICT (client_id, window_start) DO UPDATE
         SET request_count = import.upload_rate_limits.request_count + 1
       WHERE import.upload_rate_limits.request_count < $4
       RETURNING request_count`,
      [clientId, windowStart, expiresAt, this.options.maxRequests],
    );

    this.pruneCounter += 1;
    if (this.pruneCounter >= 200) {
      this.pruneCounter = 0;
      void this.pool
        .query('DELETE FROM import.upload_rate_limits WHERE expires_at < now()')
        .catch(() => undefined);
    }

    const row = res.rows[0];
    if (!row) {
      const retryAfterMs = Math.max(1000, windowEndMs - currentMs);
      return {
        allowed: false,
        limit: this.options.maxRequests,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    return {
      allowed: true,
      limit: this.options.maxRequests,
      remaining: Math.max(0, this.options.maxRequests - row.request_count),
      retryAfterSeconds: 0,
    };
  }
}
