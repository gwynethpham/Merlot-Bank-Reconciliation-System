import {
  type DynamicModule,
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { AppLoggerService, PINO_LOGGER_TOKEN } from './app-logger.service.js';
import { CorrelationIdMiddleware } from './correlation-id.middleware.js';
import { createPinoLogger, type CreatePinoLoggerOptions } from './pino-logger.js';

@Module({})
export class LoggingModule implements NestModule {
  static forRoot(options: CreatePinoLoggerOptions): DynamicModule {
    const pinoInstance = createPinoLogger(options);

    return {
      module: LoggingModule,
      global: true,
      providers: [
        {
          provide: PINO_LOGGER_TOKEN,
          useValue: pinoInstance,
        },
        AppLoggerService,
      ],
      exports: [PINO_LOGGER_TOKEN, AppLoggerService],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationIdMiddleware).forRoutes('*');
  }
}
