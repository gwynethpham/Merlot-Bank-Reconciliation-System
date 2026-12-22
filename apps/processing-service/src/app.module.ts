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

export const ProcessingServiceEnvSchema = BaseServiceEnvSchema.extend({
  PROCESSING_SERVICE_PORT: z.coerce.number().int().min(1).max(65535).default(3003),
});

export type ProcessingServiceEnv = z.infer<typeof ProcessingServiceEnvSchema>;

@Module({
  imports: [
    EnvConfigModule.forRoot(ProcessingServiceEnvSchema),
    LoggingModule.forRoot({
      service: 'processing-service',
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
