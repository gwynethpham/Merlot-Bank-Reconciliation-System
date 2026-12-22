import { Inject, Injectable, type LoggerService } from '@nestjs/common';
import type { Logger } from 'pino';

export const PINO_LOGGER_TOKEN = Symbol('PINO_LOGGER');

@Injectable()
export class AppLoggerService implements LoggerService {
  constructor(@Inject(PINO_LOGGER_TOKEN) private readonly pinoLogger: Logger) {}

  get raw(): Logger {
    return this.pinoLogger;
  }

  log(message: unknown, context?: string): void {
    this.write('info', message, context);
  }

  error(message: unknown, trace?: string, context?: string): void {
    if (message instanceof Error) {
      this.pinoLogger.error(
        {
          err: message,
          ...(trace ? { trace } : {}),
          ...(context ? { context } : {}),
        },
        message.message,
      );
      return;
    }
    if (typeof message === 'object' && message !== null) {
      this.pinoLogger.error({
        ...message,
        ...(trace ? { trace } : {}),
        ...(context ? { context } : {}),
      });
      return;
    }
    this.pinoLogger.error(
      { ...(trace ? { trace } : {}), ...(context ? { context } : {}) },
      String(message),
    );
  }

  warn(message: unknown, context?: string): void {
    this.write('warn', message, context);
  }

  debug(message: unknown, context?: string): void {
    this.write('debug', message, context);
  }

  verbose(message: unknown, context?: string): void {
    this.write('trace', message, context);
  }

  private write(
    level: 'info' | 'warn' | 'debug' | 'trace',
    message: unknown,
    context?: string,
  ): void {
    if (message instanceof Error) {
      this.pinoLogger[level]({ err: message, ...(context ? { context } : {}) }, message.message);
      return;
    }
    if (typeof message === 'object' && message !== null) {
      this.pinoLogger[level]({ ...message, ...(context ? { context } : {}) });
      return;
    }
    this.pinoLogger[level](context ? { context } : {}, String(message));
  }
}
