import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppLoggerService, ENV_CONFIG_TOKEN } from '@bankrec/common';
import { AppModule, type ImportServiceEnv } from './app.module.js';

function loadHttpsOptions(): { key: Buffer; cert: Buffer } | undefined {
  const certPath = process.env['TLS_CERT_PATH']?.trim();
  const keyPath = process.env['TLS_KEY_PATH']?.trim();
  if (!certPath && !keyPath) {
    return undefined;
  }
  if (!certPath || !keyPath) {
    throw new Error('Both TLS_CERT_PATH and TLS_KEY_PATH must be provided together');
  }
  return {
    cert: readFileSync(certPath),
    key: readFileSync(keyPath),
  };
}

async function bootstrap(): Promise<void> {
  const httpsOptions = loadHttpsOptions();
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(process.env), {
    bufferLogs: true,
    ...(httpsOptions ? { httpsOptions } : {}),
  });
  app.disable('x-powered-by');
  app.enableShutdownHooks();

  const logger = app.get(AppLoggerService);
  app.useLogger(logger);

  const config = app.get<ImportServiceEnv>(ENV_CONFIG_TOKEN);
  await app.listen(config.IMPORT_SERVICE_PORT);
  logger.log(
    { event: 'service_started', port: config.IMPORT_SERVICE_PORT, tls: Boolean(httpsOptions) },
    'Bootstrap',
  );
}

void bootstrap();
