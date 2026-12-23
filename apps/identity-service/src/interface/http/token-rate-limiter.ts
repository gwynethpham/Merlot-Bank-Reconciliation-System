export const TOKEN_RATE_LIMITER_TOKEN = Symbol('TOKEN_RATE_LIMITER');

export interface TokenRateLimitDecision {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

export interface TokenRateLimiterOptions {
  readonly maxRequests: number;
  readonly windowMs: number;
  readonly maxKeys?: number;
  readonly now?: () => number;
}

/**
 * Memory-bounded sliding-window rate limiter protecting bcrypt password verification
 * on POST /oauth/token (P7-15, R-3).
 *
 * Uses O(1) FIFO eviction at `maxKeys` so random caller keys cannot cause unbounded
 * memory growth or O(N) scan stalls.
 */
export class TokenRateLimiter {
  private readonly timestampsByKey = new Map<string, number[]>();
  private readonly now: () => number;
  private readonly maxKeys: number;

  constructor(private readonly options: TokenRateLimiterOptions) {
    this.now = options.now ?? (() => Date.now());
    this.maxKeys = options.maxKeys ?? 10_000;
  }

  consume(key: string): TokenRateLimitDecision {
    return this.consumeAll([key]);
  }

  /**
   * Atomically evaluates and consumes across multiple buckets (e.g. per-IP and per-(IP, clientId))
   * so random client_ids cannot bypass per-IP throttling and one IP cannot lock out another IP (R-3).
   */
  consumeAll(keys: readonly string[]): TokenRateLimitDecision {
    const current = this.now();
    const cutoff = current - this.options.windowMs;
    const uniqueKeys = [...new Set(keys)];
    const activeByKey = new Map<string, number[]>();

    for (const key of uniqueKeys) {
      const existing = this.timestampsByKey.get(key) ?? [];
      const active = existing.filter((ts) => ts > cutoff);
      if (active.length >= this.options.maxRequests) {
        const oldest = active[0] ?? current;
        const retryAfterMs = Math.max(1000, oldest + this.options.windowMs - current);
        this.touchKey(key, active);
        return {
          allowed: false,
          limit: this.options.maxRequests,
          remaining: 0,
          retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
        };
      }
      activeByKey.set(key, active);
    }

    let minRemaining = this.options.maxRequests;
    for (const [key, active] of activeByKey.entries()) {
      active.push(current);
      this.touchKey(key, active);
      minRemaining = Math.min(minRemaining, Math.max(0, this.options.maxRequests - active.length));
    }

    return {
      allowed: true,
      limit: this.options.maxRequests,
      remaining: minRemaining,
      retryAfterSeconds: 0,
    };
  }

  getTrackedKeyCount(): number {
    return this.timestampsByKey.size;
  }

  private touchKey(key: string, timestamps: number[]): void {
    if (this.timestampsByKey.has(key)) {
      this.timestampsByKey.delete(key);
    } else if (this.timestampsByKey.size >= this.maxKeys) {
      const oldestKey = this.timestampsByKey.keys().next().value;
      if (oldestKey !== undefined) {
        this.timestampsByKey.delete(oldestKey);
      }
    }
    this.timestampsByKey.set(key, timestamps);
  }
}
