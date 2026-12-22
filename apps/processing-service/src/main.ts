import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppLoggerService, ENV_CONFIG_TOKEN } from '@bankrec/common';
import { AppModule, type ProcessingServiceEnv } from './app.module.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const logger = app.get(AppLoggerService);
  app.useLogger(logger);

  const config = app.get<ProcessingServiceEnv>(ENV_CONFIG_TOKEN);
  await app.listen(config.PROCESSING_SERVICE_PORT);
  logger.log({ event: 'service_started', port: config.PROCESSING_SERVICE_PORT }, 'Bootstrap');
}

void bootstrap();
