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

/**
 * In-memory per-client sliding-window rate limiter keyed by OAuth2 client_id (uploaded_by).
 */
export class PerClientRateLimiter {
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
