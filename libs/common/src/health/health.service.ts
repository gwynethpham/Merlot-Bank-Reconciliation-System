import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  HealthCheckDetail,
  HealthIndicator,
  LivenessResponse,
  ReadinessResponse,
} from './health.types.js';

export const HEALTH_INDICATORS_TOKEN = Symbol('HEALTH_INDICATORS');

@Injectable()
export class HealthService {
  private readonly indicators: readonly HealthIndicator[];

  constructor(
    @Optional()
    @Inject(HEALTH_INDICATORS_TOKEN)
    indicators?: readonly HealthIndicator[],
  ) {
    this.indicators = indicators ?? [];
  }

  checkLiveness(): LivenessResponse {
    return { status: 'ok' };
  }

  async checkReadiness(): Promise<{ ok: boolean; body: ReadinessResponse }> {
    const entries = await Promise.all(
      this.indicators.map(async (indicator): Promise<[string, HealthCheckDetail]> => {
        try {
          const result = await indicator.check();
          return [indicator.name, result];
        } catch {
          return [indicator.name, { status: 'down', message: 'Dependency unavailable' }];
        }
      }),
    );

    const checks: Record<string, HealthCheckDetail> = Object.fromEntries(entries);
    const ok = entries.every(([, detail]) => detail.status === 'up');

    return {
      ok,
      body: {
        status: ok ? 'ok' : 'error',
        checks,
      },
    };
  }
}
