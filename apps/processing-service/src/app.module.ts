import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import {
  Inject,
  Injectable,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import {
  AmqpMessageBusAdapter,
  AppLoggerService,
  BaseServiceEnvSchema,
  ENV_CONFIG_TOKEN,
  EnvConfigModule,
  HEALTH_INDICATORS_TOKEN,
  HealthController,
  HealthService,
  LoggingModule,
  MESSAGE_BUS_TOKEN,
  MetricsModule,
  MetricsService,
  OutboxRelay,
  ProblemDetailsExceptionFilter,
  createPostgresHealthIndicator,
  createRabbitMqHealthIndicator,
  type HealthIndicator,
  type MessageBus,
} from '@bankrec/common';
import type { Pool } from 'pg';
import { z } from 'zod';
import { HandleDlqUseCase } from './application/handle-dlq.use-case.js';
import { BATCH_WRITER_TOKEN, type BatchWriterPort } from './application/ports/batch-writer.port.js';
import {
  OBJECT_READER_TOKEN,
  type ObjectReaderPort,
} from './application/ports/object-reader.port.js';
import {
  PROCESSING_JOB_REPOSITORY_TOKEN,
  type ProcessingJobRepositoryPort,
} from './application/ports/processing-job.repository.port.js';
import { ProcessImportUseCase } from './application/process-import.use-case.js';
import { PARSER_REGISTRY_TOKEN, ParserRegistry } from './infrastructure/parsers/parser.registry.js';
import { PostgresBatchWriter } from './infrastructure/postgres/batch-writer.js';
import { LEDGER_PG_POOL_TOKEN, createLedgerPgPool } from './infrastructure/postgres/pg.pool.js';
import { PostgresProcessingJobRepository } from './infrastructure/postgres/processing-job.repository.js';
import {
  ROW_ERRORS_READER_TOKEN,
  RowErrorsReader,
} from './infrastructure/postgres/row-errors.reader.js';
import { S3ObjectReader } from './infrastructure/s3/object-reader.js';
import { DlqConsumer } from './interface/consumers/dlq.consumer.js';
import { ProcessCommandConsumer } from './interface/consumers/process-command.consumer.js';
import { InternalErrorsController } from './interface/http/internal-errors.controller.js';
import { INTERNAL_TOKEN_VALUE, InternalTokenGuard } from './interface/http/internal-token.guard.js';
import { ShutdownCoordinator, type ShutdownFlag } from './interface/shutdown.js';

export const OUTBOX_RELAY_TOKEN = Symbol('LEDGER_OUTBOX_RELAY');
export const COMMAND_CONSUMER_TOKEN = Symbol('PROCESS_COMMAND_CONSUMER');
export const DLQ_CONSUMER_TOKEN = Symbol('DLQ_CONSUMER');
export const SHUTDOWN_COORDINATOR_TOKEN = Symbol('SHUTDOWN_COORDINATOR');
export const SHUTDOWN_FLAG_TOKEN = Symbol('SHUTDOWN_FLAG');

export const ProcessingServiceEnvSchema = BaseServiceEnvSchema.extend({
  PROCESSING_SERVICE_PORT: z.coerce.number().int().min(1).max(65535).default(3003),
  POSTGRES_HOST: z.string().min(1).default('127.0.0.1'),
  POSTGRES_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  POSTGRES_DB: z.string().min(1).default('bankrec'),
  POSTGRES_SSL: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  LEDGER_DB_USER: z.string().min(1).default('ledger_svc'),
  LEDGER_DB_PASSWORD: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().min(1).default('ap-southeast-1'),
  S3_BUCKET: z.string().min(1).default('bankrec-imports'),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  INTERNAL_API_TOKEN: z.string().min(1).optional(),
  INTERNAL_TOKEN: z.string().min(1).optional(),
  BATCH_SIZE: z.coerce.number().int().min(1).max(100_000).default(10_000),
  PREFETCH: z.coerce.number().int().min(1).max(100).default(1),
  LEASE_DURATION_MS: z.coerce.number().int().min(5_000).max(3_600_000).default(120_000),
  OUTBOX_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(500),
  OUTBOX_BATCH: z.coerce.number().int().min(1).max(1000).default(50),
  XLSX_MAX_UNCOMPRESSED_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .default(500 * 1024 * 1024),
  XLSX_MAX_ENTRIES: z.coerce.number().int().min(1).default(1000),
  WORKER_ID: z.string().min(1).optional(),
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
});

export type ProcessingServiceEnv = z.infer<typeof ProcessingServiceEnvSchema>;

@Injectable()
export class ProcessingWorkerLifecycle implements OnModuleInit, OnApplicationShutdown {
  constructor(
    @Inject(ENV_CONFIG_TOKEN) private readonly config: ProcessingServiceEnv,
    @Inject(MESSAGE_BUS_TOKEN) private readonly messageBus: MessageBus,
    @Inject(OUTBOX_RELAY_TOKEN) private readonly outboxRelay: OutboxRelay,
    @Inject(COMMAND_CONSUMER_TOKEN) private readonly commandConsumer: ProcessCommandConsumer,
    @Inject(DLQ_CONSUMER_TOKEN) private readonly dlqConsumer: DlqConsumer,
    @Inject(SHUTDOWN_COORDINATOR_TOKEN) private readonly shutdownCoordinator: ShutdownCoordinator,
    @Inject(SHUTDOWN_FLAG_TOKEN) private readonly shutdownFlag: ShutdownFlag,
    private readonly logger: AppLoggerService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.config.ENABLE_WORKERS) {
      this.logger.log({ event: 'workers_disabled' }, 'ProcessingWorkerLifecycle');
      return;
    }

    await this.messageBus.connect();
    await this.messageBus.assertTopology();
    this.outboxRelay.start();
    await this.commandConsumer.start();
    await this.dlqConsumer.start();

    this.logger.log(
      { event: 'processing_workers_started', prefetch: this.config.PREFETCH },
      'ProcessingWorkerLifecycle',
    );
  }

  async onApplicationShutdown(signal?: string): Promise<void> {
    this.shutdownFlag.shuttingDown = true;
    await this.shutdownCoordinator.shutdown(signal);
  }
}

@Module({
  imports: [
    EnvConfigModule.forRoot(ProcessingServiceEnvSchema),
    LoggingModule.forRoot({
      service: 'processing-service',
      level: process.env['LOG_LEVEL'] ?? 'info',
    }),
    MetricsModule.forRoot({
      service: 'processing-service',
    }),
  ],
  controllers: [HealthController, InternalErrorsController],
  providers: [
    {
      provide: APP_FILTER,
      useClass: ProblemDetailsExceptionFilter,
    },
    {
      provide: SHUTDOWN_FLAG_TOKEN,
      useFactory: (): ShutdownFlag => ({ shuttingDown: false }),
    },
    {
      provide: INTERNAL_TOKEN_VALUE,
      inject: [ENV_CONFIG_TOKEN],
      useFactory: (config: ProcessingServiceEnv): string =>
        config.INTERNAL_API_TOKEN ?? config.INTERNAL_TOKEN ?? '',
    },
    InternalTokenGuard,
    {
      provide: LEDGER_PG_POOL_TOKEN,
      inject: [ENV_CONFIG_TOKEN],
      useFactory: (config: ProcessingServiceEnv): Pool =>
        createLedgerPgPool({
          host: config.POSTGRES_HOST,
          port: config.POSTGRES_PORT,
          database: config.POSTGRES_DB,
          user: config.LEDGER_DB_USER,
          password: config.LEDGER_DB_PASSWORD,
          ssl: config.POSTGRES_SSL,
        }),
    },
    {
      provide: HEALTH_INDICATORS_TOKEN,
      inject: [LEDGER_PG_POOL_TOKEN, ENV_CONFIG_TOKEN],
      useFactory: (pool: Pool, config: ProcessingServiceEnv): readonly HealthIndicator[] => [
        createPostgresHealthIndicator(pool),
        createRabbitMqHealthIndicator(config.RABBITMQ_URL),
      ],
    },
    HealthService,
    {
      provide: MESSAGE_BUS_TOKEN,
      inject: [ENV_CONFIG_TOKEN, AppLoggerService],
      useFactory: (config: ProcessingServiceEnv, logger: AppLoggerService): MessageBus =>
        new AmqpMessageBusAdapter({
          url: config.RABBITMQ_URL,
          logger: logger.raw,
        }),
    },
    {
      provide: OBJECT_READER_TOKEN,
      inject: [ENV_CONFIG_TOKEN],
      useFactory: (config: ProcessingServiceEnv): S3ObjectReader =>
        new S3ObjectReader({
          ...(config.S3_ENDPOINT ? { endpoint: config.S3_ENDPOINT } : {}),
          region: config.S3_REGION,
          bucket: config.S3_BUCKET,
          accessKeyId: config.S3_ACCESS_KEY,
          secretAccessKey: config.S3_SECRET_KEY,
          forcePathStyle: config.S3_FORCE_PATH_STYLE,
        }),
    },
    {
      provide: PARSER_REGISTRY_TOKEN,
      inject: [ENV_CONFIG_TOKEN],
      useFactory: (config: ProcessingServiceEnv): ParserRegistry =>
        new ParserRegistry({
          maxUncompressedBytes: config.XLSX_MAX_UNCOMPRESSED_BYTES,
          maxEntries: config.XLSX_MAX_ENTRIES,
        }),
    },
    {
      provide: BATCH_WRITER_TOKEN,
      inject: [LEDGER_PG_POOL_TOKEN],
      useFactory: (pool: Pool): BatchWriterPort => new PostgresBatchWriter(pool),
    },
    {
      provide: PROCESSING_JOB_REPOSITORY_TOKEN,
      inject: [LEDGER_PG_POOL_TOKEN],
      useFactory: (pool: Pool): ProcessingJobRepositoryPort =>
        new PostgresProcessingJobRepository(pool),
    },
    {
      provide: ROW_ERRORS_READER_TOKEN,
      inject: [LEDGER_PG_POOL_TOKEN],
      useFactory: (pool: Pool): RowErrorsReader => new RowErrorsReader(pool),
    },
    {
      provide: ProcessImportUseCase,
      inject: [
        PROCESSING_JOB_REPOSITORY_TOKEN,
        BATCH_WRITER_TOKEN,
        OBJECT_READER_TOKEN,
        PARSER_REGISTRY_TOKEN,
        ENV_CONFIG_TOKEN,
        AppLoggerService,
        MetricsService,
      ],
      useFactory: (
        jobRepo: ProcessingJobRepositoryPort,
        batchWriter: BatchWriterPort,
        objectReader: ObjectReaderPort,
        parserRegistry: ParserRegistry,
        config: ProcessingServiceEnv,
        logger: AppLoggerService,
        metrics: MetricsService,
      ): ProcessImportUseCase =>
        new ProcessImportUseCase(
          jobRepo,
          batchWriter,
          objectReader,
          parserRegistry,
          {
            batchSize: config.BATCH_SIZE,
            leaseDurationMs: config.LEASE_DURATION_MS,
          },
          logger.raw,
          metrics,
        ),
    },
    {
      provide: HandleDlqUseCase,
      inject: [PROCESSING_JOB_REPOSITORY_TOKEN, AppLoggerService, MetricsService],
      useFactory: (
        jobRepo: ProcessingJobRepositoryPort,
        logger: AppLoggerService,
        metrics: MetricsService,
      ): HandleDlqUseCase => new HandleDlqUseCase(jobRepo, logger.raw, metrics),
    },
    {
      provide: OUTBOX_RELAY_TOKEN,
      inject: [LEDGER_PG_POOL_TOKEN, MESSAGE_BUS_TOKEN, ENV_CONFIG_TOKEN, AppLoggerService],
      useFactory: (
        pool: Pool,
        messageBus: MessageBus,
        config: ProcessingServiceEnv,
        logger: AppLoggerService,
      ): OutboxRelay =>
        new OutboxRelay({
          schema: 'ledger',
          pool,
          messageBus,
          pollIntervalMs: config.OUTBOX_POLL_MS,
          batchSize: config.OUTBOX_BATCH,
          logger: logger.raw,
        }),
    },
    {
      provide: COMMAND_CONSUMER_TOKEN,
      inject: [
        MESSAGE_BUS_TOKEN,
        ProcessImportUseCase,
        ENV_CONFIG_TOKEN,
        SHUTDOWN_FLAG_TOKEN,
        AppLoggerService,
      ],
      useFactory: (
        messageBus: MessageBus,
        useCase: ProcessImportUseCase,
        config: ProcessingServiceEnv,
        shutdownFlag: ShutdownFlag,
        logger: AppLoggerService,
      ): ProcessCommandConsumer => {
        const workerId =
          config.WORKER_ID ?? `processing-${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`;
        return new ProcessCommandConsumer(messageBus, useCase, {
          workerId,
          prefetch: config.PREFETCH,
          shouldStop: () => shutdownFlag.shuttingDown,
          logger: logger.raw,
        });
      },
    },
    {
      provide: DLQ_CONSUMER_TOKEN,
      inject: [MESSAGE_BUS_TOKEN, HandleDlqUseCase, AppLoggerService],
      useFactory: (
        messageBus: MessageBus,
        useCase: HandleDlqUseCase,
        logger: AppLoggerService,
      ): DlqConsumer => new DlqConsumer(messageBus, useCase, logger.raw),
    },
    {
      provide: SHUTDOWN_COORDINATOR_TOKEN,
      inject: [
        COMMAND_CONSUMER_TOKEN,
        DLQ_CONSUMER_TOKEN,
        OUTBOX_RELAY_TOKEN,
        MESSAGE_BUS_TOKEN,
        LEDGER_PG_POOL_TOKEN,
        SHUTDOWN_FLAG_TOKEN,
        OBJECT_READER_TOKEN,
        AppLoggerService,
      ],
      useFactory: (
        commandConsumer: ProcessCommandConsumer,
        dlqConsumer: DlqConsumer,
        outboxRelay: OutboxRelay,
        messageBus: MessageBus,
        pgPool: Pool,
        shutdownFlag: ShutdownFlag,
        objectReader: S3ObjectReader,
        logger: AppLoggerService,
      ): ShutdownCoordinator =>
        new ShutdownCoordinator({
          commandConsumer,
          dlqConsumer,
          outboxRelay,
          messageBus,
          pgPool,
          shutdownFlag,
          onDestroyS3: () => objectReader.destroy(),
          logger: logger.raw,
        }),
    },
    ProcessingWorkerLifecycle,
  ],
})
export class AppModule {}
