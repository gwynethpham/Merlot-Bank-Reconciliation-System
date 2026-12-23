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
import { ProcessingServiceEnvSchema, type ProcessingServiceEnv } from './config/env.schema.js';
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
import { LeaseRecovery } from './interface/lease-recovery.js';
import { ShutdownCoordinator, type ShutdownFlag } from './interface/shutdown.js';

export const OUTBOX_RELAY_TOKEN = Symbol('LEDGER_OUTBOX_RELAY');
export const COMMAND_CONSUMER_TOKEN = Symbol('PROCESS_COMMAND_CONSUMER');
export const DLQ_CONSUMER_TOKEN = Symbol('DLQ_CONSUMER');
export const SHUTDOWN_COORDINATOR_TOKEN = Symbol('SHUTDOWN_COORDINATOR');
export const SHUTDOWN_FLAG_TOKEN = Symbol('SHUTDOWN_FLAG');

export { ProcessingServiceEnvSchema, type ProcessingServiceEnv };

@Injectable()
export class ProcessingWorkerLifecycle implements OnModuleInit, OnApplicationShutdown {
  constructor(
    @Inject(ENV_CONFIG_TOKEN) private readonly config: ProcessingServiceEnv,
    @Inject(MESSAGE_BUS_TOKEN) private readonly messageBus: MessageBus,
    @Inject(OUTBOX_RELAY_TOKEN) private readonly outboxRelay: OutboxRelay,
    @Inject(COMMAND_CONSUMER_TOKEN) private readonly commandConsumer: ProcessCommandConsumer,
    @Inject(DLQ_CONSUMER_TOKEN) private readonly dlqConsumer: DlqConsumer,
    @Inject(LeaseRecovery) private readonly leaseRecovery: LeaseRecovery,
    @Inject(SHUTDOWN_COORDINATOR_TOKEN) private readonly shutdownCoordinator: ShutdownCoordinator,
    @Inject(SHUTDOWN_FLAG_TOKEN) private readonly shutdownFlag: ShutdownFlag,
    @Inject(AppLoggerService) private readonly logger: AppLoggerService,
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
    this.leaseRecovery.start();

    this.logger.log(
      { event: 'processing_workers_started', prefetch: this.config.PREFETCH },
      'ProcessingWorkerLifecycle',
    );
  }

  async onApplicationShutdown(signal?: string): Promise<void> {
    this.shutdownFlag.shuttingDown = true;
    await Promise.all([this.leaseRecovery.stop(), this.shutdownCoordinator.shutdown(signal)]);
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
          ...(config.POSTGRES_SSL_CA_PATH ? { sslCaPath: config.POSTGRES_SSL_CA_PATH } : {}),
        }),
    },
    {
      provide: HEALTH_INDICATORS_TOKEN,
      inject: [LEDGER_PG_POOL_TOKEN, ENV_CONFIG_TOKEN, MESSAGE_BUS_TOKEN],
      useFactory: (
        pool: Pool,
        config: ProcessingServiceEnv,
        messageBus: MessageBus,
      ): readonly HealthIndicator[] => [
        createPostgresHealthIndicator(pool),
        createRabbitMqHealthIndicator(config.ENABLE_WORKERS ? messageBus : config.RABBITMQ_URL),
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
          ...(config.S3_ACCESS_KEY ? { accessKeyId: config.S3_ACCESS_KEY } : {}),
          ...(config.S3_SECRET_KEY ? { secretAccessKey: config.S3_SECRET_KEY } : {}),
          forcePathStyle: config.S3_FORCE_PATH_STYLE,
        }),
    },
    {
      provide: PARSER_REGISTRY_TOKEN,
      inject: [ENV_CONFIG_TOKEN],
      useFactory: (config: ProcessingServiceEnv): ParserRegistry =>
        new ParserRegistry({
          zipLimits: {
            maxUncompressedBytes: config.XLSX_MAX_UNCOMPRESSED_BYTES,
            maxEntries: config.XLSX_MAX_ENTRIES,
          },
          csvMaxRecordBytes: config.CSV_MAX_RECORD_BYTES,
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
      useFactory: (pool: Pool): PostgresProcessingJobRepository =>
        new PostgresProcessingJobRepository(pool),
    },
    {
      provide: LeaseRecovery,
      inject: [PROCESSING_JOB_REPOSITORY_TOKEN, ENV_CONFIG_TOKEN, AppLoggerService],
      useFactory: (
        jobRepo: PostgresProcessingJobRepository,
        config: ProcessingServiceEnv,
        logger: AppLoggerService,
      ) =>
        new LeaseRecovery(
          jobRepo,
          {
            intervalMs: Math.min(60_000, Math.floor(config.LEASE_DURATION_MS / 2)),
            minimumRepublishMs: config.LEASE_DURATION_MS,
            batchSize: config.OUTBOX_BATCH,
          },
          logger.raw,
        ),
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
            batchMaxBytes: config.BATCH_MAX_BYTES,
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
