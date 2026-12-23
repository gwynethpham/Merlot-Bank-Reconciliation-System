import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { AppLoggerService, ENV_CONFIG_TOKEN } from '@bankrec/common';
import { AppModule, type ProcessingServiceEnv } from './app.module.js';

function resolveHttpsOptions(): { key: Buffer; cert: Buffer } | undefined {
  const certPath = process.env['TLS_CERT_PATH']?.trim();
  const keyPath = process.env['TLS_KEY_PATH']?.trim();
  if (!certPath && !keyPath) {
    return undefined;
  }
  if (!certPath || !keyPath) {
    throw new Error('TLS_CERT_PATH and TLS_KEY_PATH must both be set when enabling HTTPS');
  }
  return {
    cert: readFileSync(certPath),
    key: readFileSync(keyPath),
  };
}

async function bootstrap(): Promise<void> {
  const httpsOptions = resolveHttpsOptions();
  const app = await NestFactory.create(AppModule, {
    bufferLogs: true,
    ...(httpsOptions ? { httpsOptions } : {}),
  });
  const logger = app.get(AppLoggerService);
  app.useLogger(logger);
  app.enableShutdownHooks();

  const config = app.get<ProcessingServiceEnv>(ENV_CONFIG_TOKEN);
  await app.listen(config.PROCESSING_SERVICE_PORT);
  logger.log(
    { event: 'service_started', port: config.PROCESSING_SERVICE_PORT, tls: Boolean(httpsOptions) },
    'Bootstrap',
  );
}

void bootstrap();
