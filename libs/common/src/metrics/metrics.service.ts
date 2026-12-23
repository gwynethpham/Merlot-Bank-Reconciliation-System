import { Inject, Injectable, type OnApplicationShutdown, Optional } from '@nestjs/common';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import { ENV_CONFIG_TOKEN } from '../config/env-config.module.js';
import {
  METRICS_OPTIONS_TOKEN,
  type ImportFileType,
  type ImportRowOutcome,
  type ImportTerminalStatus,
  type MetricsModuleOptions,
} from './metrics.types.js';

interface ConfigWithMetricsToken {
  readonly METRICS_INTERNAL_TOKEN?: string | undefined;
  readonly NODE_ENV?: string | undefined;
}

@Injectable()
export class MetricsService implements OnApplicationShutdown {
  readonly registry: Registry;
  private readonly internalToken: string | undefined;

  private readonly httpRequestsTotal: Counter<'method' | 'route' | 'status_code'>;
  private readonly httpRequestDurationSeconds: Histogram<'method' | 'route' | 'status_code'>;
  private readonly importJobDurationSeconds: Histogram<'file_type' | 'status'>;
  private readonly importRowsProcessedTotal: Counter<'file_type' | 'outcome'>;
  private readonly importRowsPerSecond: Gauge<'file_type'>;
  private readonly importBatchDurationSeconds: Histogram<'file_type'>;
  private readonly dlqMessagesTotal: Counter<'queue'>;
  private readonly dlqDepth: Gauge<'queue'>;

  constructor(
    @Inject(METRICS_OPTIONS_TOKEN) options: MetricsModuleOptions,
    @Optional() @Inject(ENV_CONFIG_TOKEN) envConfig?: ConfigWithMetricsToken,
  ) {
    this.registry = new Registry();
    this.registry.setDefaultLabels({ service: options.service });

    const configuredToken =
      options.internalToken !== undefined
        ? options.internalToken
        : envConfig?.METRICS_INTERNAL_TOKEN;
    const trimmed = configuredToken?.trim();
    this.internalToken = trimmed && trimmed.length > 0 ? trimmed : undefined;

    const shouldCollectDefaults =
      options.collectDefaultMetrics ?? (envConfig?.NODE_ENV ?? process.env['NODE_ENV']) !== 'test';
    if (shouldCollectDefaults) {
      collectDefaultMetrics({ register: this.registry });
    }

    this.httpRequestsTotal = new Counter({
      name: 'bankrec_http_requests_total',
      help: 'Total HTTP requests served by the service',
      labelNames: ['method', 'route', 'status_code'] as const,
      registers: [this.registry],
    });

    this.httpRequestDurationSeconds = new Histogram({
      name: 'bankrec_http_request_duration_seconds',
      help: 'HTTP request latency in seconds',
      labelNames: ['method', 'route', 'status_code'] as const,
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });

    this.importJobDurationSeconds = new Histogram({
      name: 'bankrec_import_job_duration_seconds',
      help: 'End-to-end processing duration of an import job in seconds',
      labelNames: ['file_type', 'status'] as const,
      buckets: [0.1, 0.5, 1, 2.5, 5, 15, 30, 60, 120, 300, 600],
      registers: [this.registry],
    });

    this.importRowsProcessedTotal = new Counter({
      name: 'bankrec_import_rows_processed_total',
      help: 'Total import rows processed by file type and validation outcome',
      labelNames: ['file_type', 'outcome'] as const,
      registers: [this.registry],
    });

    this.importRowsPerSecond = new Gauge({
      name: 'bankrec_import_rows_per_second',
      help: 'Most recently observed processing throughput in rows per second',
      labelNames: ['file_type'] as const,
      registers: [this.registry],
    });

    this.importBatchDurationSeconds = new Histogram({
      name: 'bankrec_import_batch_duration_seconds',
      help: 'Transactional COPY batch write duration in seconds',
      labelNames: ['file_type'] as const,
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
      registers: [this.registry],
    });

    this.dlqMessagesTotal = new Counter({
      name: 'bankrec_dlq_messages_total',
      help: 'Total dead-lettered messages handled by the DLQ consumer',
      labelNames: ['queue'] as const,
      registers: [this.registry],
    });

    this.dlqDepth = new Gauge({
      name: 'bankrec_dlq_depth',
      help: 'Observed dead-letter queue depth / accumulated dead-lettered jobs',
      labelNames: ['queue'] as const,
      registers: [this.registry],
    });
  }

  getInternalToken(): string | undefined {
    return this.internalToken;
  }

  getContentType(): string {
    return this.registry.contentType;
  }

  async getMetricsText(): Promise<string> {
    return this.registry.metrics();
  }

  recordHttpRequest(
    method: string,
    route: string,
    statusCode: number,
    durationSeconds: number,
  ): void {
    const labels = {
      method: method.toUpperCase(),
      route,
      status_code: String(statusCode),
    };
    this.httpRequestsTotal.inc(labels);
    if (Number.isFinite(durationSeconds) && durationSeconds >= 0) {
      this.httpRequestDurationSeconds.observe(labels, durationSeconds);
    }
  }

  observeJobDuration(
    fileType: ImportFileType,
    status: ImportTerminalStatus,
    durationSeconds: number,
  ): void {
    if (Number.isFinite(durationSeconds) && durationSeconds >= 0) {
      this.importJobDurationSeconds.observe({ file_type: fileType, status }, durationSeconds);
    }
  }

  incRowsProcessed(fileType: ImportFileType, outcome: ImportRowOutcome, count: number): void {
    if (Number.isFinite(count) && count > 0) {
      this.importRowsProcessedTotal.inc({ file_type: fileType, outcome }, count);
    }
  }

  setRowsPerSecond(fileType: ImportFileType, rowsPerSecond: number): void {
    if (Number.isFinite(rowsPerSecond) && rowsPerSecond >= 0) {
      this.importRowsPerSecond.set({ file_type: fileType }, rowsPerSecond);
    }
  }

  observeBatchDuration(fileType: ImportFileType, durationSeconds: number): void {
    if (Number.isFinite(durationSeconds) && durationSeconds >= 0) {
      this.importBatchDurationSeconds.observe({ file_type: fileType }, durationSeconds);
    }
  }

  incDlqMessages(queue: string, count = 1): void {
    if (Number.isFinite(count) && count > 0) {
      this.dlqMessagesTotal.inc({ queue }, count);
    }
  }

  incDlqDepth(queue: string, delta = 1): void {
    if (Number.isFinite(delta) && delta !== 0) {
      this.dlqDepth.inc({ queue }, delta);
    }
  }

  setDlqDepth(queue: string, depth: number): void {
    if (Number.isFinite(depth) && depth >= 0) {
      this.dlqDepth.set({ queue }, depth);
    }
  }

  onApplicationShutdown(): void {
    this.registry.clear();
  }
}
