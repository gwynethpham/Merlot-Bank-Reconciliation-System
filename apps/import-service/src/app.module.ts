import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import {
  BaseServiceEnvSchema,
  EnvConfigModule,
  HealthModule,
  LoggingModule,
  ProblemDetailsExceptionFilter,
} from '@bankrec/common';
import { z } from 'zod';

export const ImportServiceEnvSchema = BaseServiceEnvSchema.extend({
  IMPORT_SERVICE_PORT: z.coerce.number().int().min(1).max(65535).default(3002),
});

export type ImportServiceEnv = z.infer<typeof ImportServiceEnvSchema>;

@Module({
  imports: [
    EnvConfigModule.forRoot(ImportServiceEnvSchema),
    LoggingModule.forRoot({
      service: 'import-service',
      level: process.env['LOG_LEVEL'] ?? 'info',
    }),
    HealthModule.forRoot(),
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: ProblemDetailsExceptionFilter,
    },
  ],
})
export class AppModule {}
