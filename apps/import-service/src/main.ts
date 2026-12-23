import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppLoggerService, ENV_CONFIG_TOKEN } from '@bankrec/common';
import { AppModule, type ImportServiceEnv } from './app.module.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(process.env), {
    bufferLogs: true,
  });
  app.disable('x-powered-by');
  app.enableShutdownHooks();

  const logger = app.get(AppLoggerService);
  app.useLogger(logger);

  const config = app.get<ImportServiceEnv>(ENV_CONFIG_TOKEN);
  await app.listen(config.IMPORT_SERVICE_PORT);
  logger.log({ event: 'service_started', port: config.IMPORT_SERVICE_PORT }, 'Bootstrap');
}

void bootstrap();
