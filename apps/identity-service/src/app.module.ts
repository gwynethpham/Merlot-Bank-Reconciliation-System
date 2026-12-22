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

export const IdentityServiceEnvSchema = BaseServiceEnvSchema.extend({
  IDENTITY_SERVICE_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
});

export type IdentityServiceEnv = z.infer<typeof IdentityServiceEnvSchema>;

@Module({
  imports: [
    EnvConfigModule.forRoot(IdentityServiceEnvSchema),
    LoggingModule.forRoot({
      service: 'identity-service',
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
