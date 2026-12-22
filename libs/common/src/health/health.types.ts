export interface HealthCheckDetail {
  readonly status: 'up' | 'down';
  readonly message?: string;
}

export interface HealthIndicator {
  readonly name: string;
  check(): Promise<HealthCheckDetail>;
}

export interface LivenessResponse {
  readonly status: 'ok';
}

export interface ReadinessResponse {
  readonly status: 'ok' | 'error';
  readonly checks: Record<string, HealthCheckDetail>;
}
