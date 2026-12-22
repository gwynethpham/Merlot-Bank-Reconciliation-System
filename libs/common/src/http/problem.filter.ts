import { STATUS_CODES } from 'node:http';
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Inject,
  Optional,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppLoggerService } from '../logging/app-logger.service.js';
import { getCorrelationId } from '../logging/correlation-context.js';

export interface ProblemDetails {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail: string;
  readonly instance: string;
  readonly correlationId?: string;
  readonly errors?: unknown;
}

export const PROBLEM_JSON_CONTENT_TYPE = 'application/problem+json';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function defaultTitleForStatus(status: number): string {
  return STATUS_CODES[status] ?? 'Error';
}

@Catch()
export class ProblemDetailsExceptionFilter implements ExceptionFilter {
  constructor(
    @Optional()
    @Inject(AppLoggerService)
    private readonly logger?: AppLoggerService,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const instance = request.originalUrl || request.url || '/';
    const correlationId = getCorrelationId();

    const problem = this.toProblemDetails(exception, instance, correlationId);

    if (response.headersSent) {
      return;
    }

    response
      .status(problem.status)
      .setHeader('Content-Type', PROBLEM_JSON_CONTENT_TYPE)
      .json(problem);
  }

  private toProblemDetails(
    exception: unknown,
    instance: string,
    correlationId: string | undefined,
  ): ProblemDetails {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();

      if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
        if (this.logger) {
          this.logger.error(
            {
              event: 'http_server_exception',
              status,
              instance,
              errorName: exception.name,
            },
            exception.stack,
            ProblemDetailsExceptionFilter.name,
          );
        }

        return {
          type: 'about:blank',
          title: defaultTitleForStatus(status),
          status,
          detail: 'An unexpected error occurred',
          instance,
          ...(correlationId ? { correlationId } : {}),
        };
      }

      const rawResponse = exception.getResponse();

      let type = 'about:blank';
      let title = defaultTitleForStatus(status);
      let detail = exception.message || title;
      let errors: unknown;

      if (typeof rawResponse === 'string') {
        detail = rawResponse;
      } else if (isRecord(rawResponse)) {
        if (typeof rawResponse['type'] === 'string' && rawResponse['type'].length > 0) {
          type = rawResponse['type'];
        }
        if (typeof rawResponse['title'] === 'string' && rawResponse['title'].length > 0) {
          title = rawResponse['title'];
        } else if (typeof rawResponse['error'] === 'string' && rawResponse['error'].length > 0) {
          title = rawResponse['error'];
        }

        const rawMessage = rawResponse['message'];
        if (typeof rawMessage === 'string' && rawMessage.length > 0) {
          detail = rawMessage;
        } else if (Array.isArray(rawMessage)) {
          detail = 'Request validation failed';
          errors = rawMessage;
        }

        if (rawResponse['errors'] !== undefined) {
          errors = rawResponse['errors'];
        }
      }

      return {
        type,
        title,
        status,
        detail,
        instance,
        ...(correlationId ? { correlationId } : {}),
        ...(errors !== undefined ? { errors } : {}),
      };
    }

    if (this.logger) {
      this.logger.error(
        {
          event: 'unhandled_exception',
          instance,
          errorName: exception instanceof Error ? exception.name : typeof exception,
        },
        exception instanceof Error ? exception.stack : undefined,
        ProblemDetailsExceptionFilter.name,
      );
    }

    return {
      type: 'about:blank',
      title: defaultTitleForStatus(HttpStatus.INTERNAL_SERVER_ERROR),
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      detail: 'An unexpected error occurred',
      instance,
      ...(correlationId ? { correlationId } : {}),
    };
  }
}
