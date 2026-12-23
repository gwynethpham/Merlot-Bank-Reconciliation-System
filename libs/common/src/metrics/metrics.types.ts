export const METRICS_OPTIONS_TOKEN = Symbol('BANKREC_METRICS_OPTIONS');

export type ImportFileType = 'csv' | 'xlsx' | 'unknown';
export type ImportTerminalStatus = 'COMPLETED' | 'COMPLETED_WITH_ERRORS' | 'FAILED';
export type ImportRowOutcome = 'valid' | 'invalid';

export interface MetricsModuleOptions {
  readonly service: string;
  readonly collectDefaultMetrics?: boolean;
  readonly internalToken?: string;
}
