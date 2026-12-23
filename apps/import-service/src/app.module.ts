import {
  type DynamicModule,
  Inject,
  Injectable,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import {
  AmqpMessageBusAdapter,
  AppLoggerService,
  BaseServiceEnvSchema,
  ENV_CONFIG_TOKEN,
  EnvConfigModule,
  HEALTH_INDICATORS_TOKEN,
  HealthController,
  HealthService,
  JWT_AUTH_OPTIONS_TOKEN,
  JwtAuthGuard,
  LoggingModule,
  MESSAGE_BUS_TOKEN,
  MetricsModule,
  OutboxRelay,
  ProblemDetailsExceptionFilter,
  createPostgresHealthIndicator,
  createRabbitMqHealthIndicator,
  createS3HealthIndicator,
  type HealthIndicator,
  type JwtAuthOptions,
  type MessageBus,
} from '@bankrec/common';
import type { Pool } from 'pg';
import { z } from 'zod';
import { ApplyProcessingEventUseCase } from './application/apply-processing-event.use-case.js';
import { JobLifecycleUseCase } from './application/job-lifecycle.use-case.js';
import {
  IMPORT_JOB_REPOSITORY_TOKEN,
  type ImportJobRepositoryPort,
} from './application/ports/import-job.repository.port.js';
import {
  OBJECT_STORAGE_TOKEN,
  type ObjectStoragePort,
} from './application/ports/object-storage.port.js';
import {
  UPLOAD_CONFIG_TOKEN,
  UploadImportUseCase,
  type UploadConfig,
} from './application/upload-import.use-case.js';
import {
  PROCESSING_CLIENT_TOKEN,
  ProcessingHttpClient,
  type ProcessingErrorsClientPort,
} from './infrastructure/http/processing.client.js';
import { PostgresImportJobRepository } from './infrastructure/postgres/import-job.repository.js';
import { IMPORT_PG_POOL_TOKEN, createImportPgPool } from './infrastructure/postgres/pg.pool.js';
import { S3ObjectStorage } from './infrastructure/s3/object-storage.js';
import { EventsConsumer } from './interface/consumers/events.consumer.js';
import { ImportsController, RATE_LIMITER_TOKEN } from './interface/http/imports.controller.js';
import {
  PostgresPerClientRateLimiter,
  type UploadRateLimiterPort,
} from './interface/http/rate-limiter.js';
import { ImportReaperJob } from './interface/jobs/reaper.js';

export const IMPORT_OUTBOX_RELAY_TOKEN = Symbol('IMPORT_OUTBOX_RELAY');
export const EVENTS_CONSUMER_TOKEN = Symbol('IMPORT_EVENTS_CONSUMER');
export const IMPORT_REAPER_TOKEN = Symbol('IMPORT_REAPER');

export const ImportServiceEnvSchema = BaseServiceEnvSchema.extend({
  IMPORT_SERVICE_PORT: z.coerce.number().int().min(1).max(65535).default(3002),
  POSTGRES_HOST: z.string().min(1).default('127.0.0.1'),
  POSTGRES_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  POSTGRES_DB: z.string().min(1).default('bankrec'),
  POSTGRES_SSL: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  POSTGRES_SSL_CA_PATH: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  IMPORT_DB_USER: z.string().min(1).default('import_svc'),
  IMPORT_DB_PASSWORD: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  S3_ENDPOINT: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  S3_REGION: z.string().min(1).default('ap-southeast-1'),
  S3_BUCKET: z.string().min(1).default('bankrec-imports'),
  S3_ACCESS_KEY: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  S3_SECRET_KEY: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  S3_FORCE_PATH_STYLE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  JWKS_URI: z.string().url().default('http://127.0.0.1:3001/.well-known/jwks.json'),
  JWT_ISSUER: z.string().min(1).default('bankrec-identity'),
  JWT_AUDIENCE: z.string().min(1).default('bankrec-api'),
  AUTH_DISABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  PROCESSING_SERVICE_URL: z.string().url().default('http://127.0.0.1:3003'),
  INTERNAL_API_TOKEN: z.string().min(1).optional(),
  INTERNAL_TOKEN: z.string().min(1).optional(),
  MAX_FILE_SIZE: z.coerce
    .number()
    .int()
    .min(1)
    .default(500 * 1024 * 1024),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(60),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  OUTBOX_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(500),
  OUTBOX_BATCH: z.coerce.number().int().min(1).max(1000).default(50),
  UPLOAD_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .default(30 * 60 * 1000),
  IDEMPOTENCY_TTL_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .default(24 * 60 * 60 * 1000),
  REAPER_INTERVAL_MS: z.coerce.number().int().min(1000).default(60_000),
  ENABLE_WORKERS: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
}).superRefine((data, ctx) => {
  if (!data.INTERNAL_API_TOKEN && !data.INTERNAL_TOKEN) {
    ctx.addIssue({
      code: 'custom',
      path: ['INTERNAL_API_TOKEN'],
      message: 'INTERNAL_API_TOKEN (or INTERNAL_TOKEN) must be set',
    });
  }
  if (data.NODE_ENV === 'production' && data.AUTH_DISABLED) {
    ctx.addIssue({
      code: 'custom',
      path: ['AUTH_DISABLED'],
      message: 'AUTH_DISABLED=true is forbidden when NODE_ENV=production',
    });
  }
  const hasAccessKey = Boolean(data.S3_ACCESS_KEY);
  const hasSecretKey = Boolean(data.S3_SECRET_KEY);
  if (hasAccessKey !== hasSecretKey) {
    ctx.addIssue({
      code: 'custom',
      path: hasAccessKey ? ['S3_SECRET_KEY'] : ['S3_ACCESS_KEY'],
      message: 'S3_ACCESS_KEY and S3_SECRET_KEY must both be provided or both omitted',
    });
  }
  if (data.S3_ENDPOINT && (!hasAccessKey || !hasSecretKey)) {
    ctx.addIssue({
      code: 'custom',
      path: ['S3_ACCESS_KEY'],
      message: 'S3_ACCESS_KEY and S3_SECRET_KEY are required when S3_ENDPOINT is set',
    });
  }
});

export type ImportServiceEnv = z.infer<typeof ImportServiceEnvSchema>;

@Injectable()
export class ImportServiceLifecycle implements OnModuleInit, OnApplicationShutdown {
  constructor(
    @Inject(ENV_CONFIG_TOKEN) private readonly config: ImportServiceEnv,
    @Inject(OBJECT_STORAGE_TOKEN) private readonly storage: ObjectStoragePort,
    @Inject(MESSAGE_BUS_TOKEN) private readonly messageBus: MessageBus,
    @Inject(IMPORT_OUTBOX_RELAY_TOKEN) private readonly outboxRelay: OutboxRelay,
    @Inject(EVENTS_CONSUMER_TOKEN) private readonly eventsConsumer: EventsConsumer,
    @Inject(IMPORT_REAPER_TOKEN) private readonly reaper: ImportReaperJob,
    @Inject(IMPORT_PG_POOL_TOKEN) private readonly pool: Pool,
    @Inject(AppLoggerService) private readonly logger: AppLoggerService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.storage.ensureBucket();

    if (!this.config.ENABLE_WORKERS) {
      this.logger.log({ event: 'import_workers_disabled' }, ImportServiceLifecycle.name);
      return;
    }

    await this.messageBus.connect();
    await this.messageBus.assertTopology();
    this.outboxRelay.start();
    await this.eventsConsumer.start();
    this.reaper.start();

    this.logger.log({ event: 'import_workers_started' }, ImportServiceLifecycle.name);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.reaper.stop().catch(() => undefined);
    await this.eventsConsumer.stop().catch(() => undefined);
    await this.outboxRelay.stop().catch(() => undefined);
    await this.messageBus.close().catch(() => undefined);
    this.storage.destroy();
    await this.pool.end().catch(() => undefined);
  }
}

@Module({})
export class AppModule {
  static forRoot(
    env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
  ): DynamicModule {
    return {
      module: AppModule,
      imports: [
        EnvConfigModule.forRoot(ImportServiceEnvSchema, { env }),
        LoggingModule.forRoot({
          service: 'import-service',
          level: env['LOG_LEVEL'] ?? 'info',
        }),
        MetricsModule.forRoot({
          service: 'import-service',
          ...(env['METRICS_INTERNAL_TOKEN']
            ? { internalToken: env['METRICS_INTERNAL_TOKEN'] }
            : {}),
        }),
      ],
      controllers: [HealthController, ImportsController],
      providers: [
        {
          provide: APP_FILTER,
          useClass: ProblemDetailsExceptionFilter,
        },
        {
          provide: JWT_AUTH_OPTIONS_TOKEN,
          inject: [ENV_CONFIG_TOKEN],
          useFactory: (config: ImportServiceEnv): JwtAuthOptions => ({
            jwksUri: config.JWKS_URI,
            issuer: config.JWT_ISSUER,
            audience: config.JWT_AUDIENCE,
            authDisabled: config.AUTH_DISABLED,
            nodeEnv: config.NODE_ENV,
          }),
        },
        {
          provide: APP_GUARD,
          useClass: JwtAuthGuard,
        },
        {
          provide: IMPORT_PG_POOL_TOKEN,
          inject: [ENV_CONFIG_TOKEN],
          useFactory: (config: ImportServiceEnv): Pool =>
            createImportPgPool({
              host: config.POSTGRES_HOST,
              port: config.POSTGRES_PORT,
              database: config.POSTGRES_DB,
              user: config.IMPORT_DB_USER,
              password: config.IMPORT_DB_PASSWORD,
              ssl: config.POSTGRES_SSL,
              ...(config.POSTGRES_SSL_CA_PATH ? { sslCaPath: config.POSTGRES_SSL_CA_PATH } : {}),
            }),
        },
        {
          provide: OBJECT_STORAGE_TOKEN,
          inject: [ENV_CONFIG_TOKEN],
          useFactory: (config: ImportServiceEnv): S3ObjectStorage =>
            new S3ObjectStorage({
              ...(config.S3_ENDPOINT ? { endpoint: config.S3_ENDPOINT } : {}),
              region: config.S3_REGION,
              bucket: config.S3_BUCKET,
              ...(config.S3_ACCESS_KEY ? { accessKeyId: config.S3_ACCESS_KEY } : {}),
              ...(config.S3_SECRET_KEY ? { secretAccessKey: config.S3_SECRET_KEY } : {}),
              forcePathStyle: config.S3_FORCE_PATH_STYLE,
            }),
        },
        {
          provide: HEALTH_INDICATORS_TOKEN,
          inject: [IMPORT_PG_POOL_TOKEN, OBJECT_STORAGE_TOKEN, ENV_CONFIG_TOKEN, MESSAGE_BUS_TOKEN],
          useFactory: (
            pool: Pool,
            storage: S3ObjectStorage,
            config: ImportServiceEnv,
            messageBus: MessageBus,
          ): readonly HealthIndicator[] => [
            createPostgresHealthIndicator(pool),
            createRabbitMqHealthIndicator(config.ENABLE_WORKERS ? messageBus : config.RABBITMQ_URL),
            createS3HealthIndicator(storage.client, storage.bucket),
          ],
        },
        HealthService,
        {
          provide: MESSAGE_BUS_TOKEN,
          inject: [ENV_CONFIG_TOKEN, AppLoggerService],
          useFactory: (config: ImportServiceEnv, logger: AppLoggerService): MessageBus =>
            new AmqpMessageBusAdapter({
              url: config.RABBITMQ_URL,
              logger: logger.raw,
            }),
        },
        {
          provide: IMPORT_JOB_REPOSITORY_TOKEN,
          inject: [IMPORT_PG_POOL_TOKEN],
          useFactory: (pool: Pool): ImportJobRepositoryPort =>
            new PostgresImportJobRepository(pool),
        },
        {
          provide: UPLOAD_CONFIG_TOKEN,
          inject: [ENV_CONFIG_TOKEN],
          useFactory: (config: ImportServiceEnv): UploadConfig => ({
            maxFileSize: config.MAX_FILE_SIZE,
          }),
        },
        {
          provide: RATE_LIMITER_TOKEN,
          inject: [IMPORT_PG_POOL_TOKEN, ENV_CONFIG_TOKEN],
          useFactory: (pool: Pool, config: ImportServiceEnv): UploadRateLimiterPort =>
            new PostgresPerClientRateLimiter(pool, {
              maxRequests: config.RATE_LIMIT_MAX,
              windowMs: config.RATE_LIMIT_WINDOW_MS,
            }),
        },
        {
          provide: PROCESSING_CLIENT_TOKEN,
          inject: [ENV_CONFIG_TOKEN],
          useFactory: (config: ImportServiceEnv): ProcessingErrorsClientPort =>
            new ProcessingHttpClient({
              baseUrl: config.PROCESSING_SERVICE_URL,
              internalToken: config.INTERNAL_API_TOKEN ?? config.INTERNAL_TOKEN ?? '',
            }),
        },
        UploadImportUseCase,
        JobLifecycleUseCase,
        ApplyProcessingEventUseCase,
        {
          provide: IMPORT_OUTBOX_RELAY_TOKEN,
          inject: [IMPORT_PG_POOL_TOKEN, MESSAGE_BUS_TOKEN, ENV_CONFIG_TOKEN, AppLoggerService],
          useFactory: (
            pool: Pool,
            messageBus: MessageBus,
            config: ImportServiceEnv,
            logger: AppLoggerService,
          ): OutboxRelay =>
            new OutboxRelay({
              schema: 'import',
              pool,
              messageBus,
              pollIntervalMs: config.OUTBOX_POLL_MS,
              batchSize: config.OUTBOX_BATCH,
              logger: logger.raw,
            }),
        },
        {
          provide: EVENTS_CONSUMER_TOKEN,
          inject: [MESSAGE_BUS_TOKEN, ApplyProcessingEventUseCase, AppLoggerService],
          useFactory: (
            messageBus: MessageBus,
            useCase: ApplyProcessingEventUseCase,
            logger: AppLoggerService,
          ): EventsConsumer =>
            new EventsConsumer(messageBus, useCase, {
              prefetch: 10,
              logger: logger.raw,
            }),
        },
        {
          provide: IMPORT_REAPER_TOKEN,
          inject: [
            IMPORT_JOB_REPOSITORY_TOKEN,
            OBJECT_STORAGE_TOKEN,
            ENV_CONFIG_TOKEN,
            AppLoggerService,
          ],
          useFactory: (
            repo: ImportJobRepositoryPort,
            storage: ObjectStoragePort,
            config: ImportServiceEnv,
            logger: AppLoggerService,
          ): ImportReaperJob =>
            new ImportReaperJob(repo, storage, {
              uploadTimeoutMs: config.UPLOAD_TIMEOUT_MS,
              idempotencyTtlMs: config.IDEMPOTENCY_TTL_MS,
              intervalMs: config.REAPER_INTERVAL_MS,
              logger: logger.raw,
            }),
        },
        ImportServiceLifecycle,
      ],
    };
  }
}
