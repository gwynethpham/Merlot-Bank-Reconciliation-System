import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppLoggerService, ENV_CONFIG_TOKEN } from '@bankrec/common';
import { AppModule, type ProcessingServiceEnv } from './app.module.js';

function loadLocalEnvIfPresent(): void {
  const candidates = [resolve(process.cwd(), '.env'), resolve(process.cwd(), '..', '..', '.env')];
  for (const envPath of candidates) {
    if (existsSync(envPath)) {
      process.loadEnvFile(envPath);
      return;
    }
  }
}

async function bootstrap(): Promise<void> {
  loadLocalEnvIfPresent();

  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const logger = app.get(AppLoggerService);
  app.useLogger(logger);
  app.enableShutdownHooks();

  const config = app.get<ProcessingServiceEnv>(ENV_CONFIG_TOKEN);
  await app.listen(config.PROCESSING_SERVICE_PORT);
  logger.log({ event: 'service_started', port: config.PROCESSING_SERVICE_PORT }, 'Bootstrap');
}

void bootstrap();
