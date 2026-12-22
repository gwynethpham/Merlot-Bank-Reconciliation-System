import { type DynamicModule, Module } from '@nestjs/common';
import { HealthController } from './health.controller.js';
import { HEALTH_INDICATORS_TOKEN, HealthService } from './health.service.js';
import type { HealthIndicator } from './health.types.js';

export interface HealthModuleOptions {
  indicators?: readonly HealthIndicator[];
}

@Module({})
export class HealthModule {
  static forRoot(options?: HealthModuleOptions): DynamicModule {
    return {
      module: HealthModule,
      controllers: [HealthController],
      providers: [
        {
          provide: HEALTH_INDICATORS_TOKEN,
          useValue: options?.indicators ?? [],
        },
        HealthService,
      ],
      exports: [HealthService],
    };
  }
}
