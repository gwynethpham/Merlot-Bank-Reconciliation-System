import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { CursorPagedErrorRowsDtoSchema, type CursorPagedErrorRowsDto } from '@bankrec/contracts';

export const PROCESSING_CLIENT_TOKEN = Symbol('PROCESSING_HTTP_CLIENT');

export interface ProcessingClientOptions {
  readonly baseUrl: string;
  readonly internalToken: string;
  readonly requestTimeoutMs?: number;
}

export type ErrorRowsPageDto = CursorPagedErrorRowsDto;

export interface ProcessingErrorsClientPort {
  getErrorsPage(
    jobId: string,
    options: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly correlationId?: string;
      readonly signal?: AbortSignal;
    },
  ): Promise<ErrorRowsPageDto>;
  openErrorsNdjsonStream(
    jobId: string,
    options: {
      readonly correlationId?: string;
      readonly signal?: AbortSignal;
    },
  ): Promise<Readable>;
}

export class ProcessingHttpClient implements ProcessingErrorsClientPort {
  private readonly baseUrl: string;
  private readonly internalToken: string;
  private readonly requestTimeoutMs: number;

  constructor(options: ProcessingClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.internalToken = options.internalToken;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
  }

  async getErrorsPage(
    jobId: string,
    options: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly correlationId?: string;
      readonly signal?: AbortSignal;
    },
  ): Promise<ErrorRowsPageDto> {
    const url = new URL(`${this.baseUrl}/internal/jobs/${encodeURIComponent(jobId)}/errors`);
    if (options.cursor !== undefined && options.cursor.length > 0) {
      url.searchParams.set('cursor', options.cursor);
    }
    if (options.limit !== undefined) {
      url.searchParams.set('limit', String(options.limit));
    }

    const timeoutSignal = AbortSignal.timeout(this.requestTimeoutMs);
    const combinedSignal = options.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          'X-Internal-Token': this.internalToken,
          Accept: 'application/json',
          ...(options.correlationId ? { 'X-Correlation-Id': options.correlationId } : {}),
        },
        signal: combinedSignal,
      });
    } catch {
      throw new BadGatewayException('Processing service unavailable while fetching errors');
    }

    if (response.status === 400) {
      const detail = await this.extractProblemDetail(response);
      throw new BadRequestException(detail ?? 'Invalid query parameters');
    }

    if (!response.ok) {
      throw new BadGatewayException('Processing service failed to return error rows');
    }

    const rawJson: unknown = await response.json();
    const parsed = CursorPagedErrorRowsDtoSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new BadGatewayException('Processing service returned an invalid error page payload');
    }
    return parsed.data;
  }

  async openErrorsNdjsonStream(
    jobId: string,
    options: {
      readonly correlationId?: string;
      readonly signal?: AbortSignal;
    },
  ): Promise<Readable> {
    const url = new URL(`${this.baseUrl}/internal/jobs/${encodeURIComponent(jobId)}/errors`);
    url.searchParams.set('stream', 'ndjson');

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          'X-Internal-Token': this.internalToken,
          Accept: 'application/x-ndjson',
          ...(options.correlationId ? { 'X-Correlation-Id': options.correlationId } : {}),
        },
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch {
      throw new BadGatewayException('Processing service unavailable while streaming errors');
    }

    if (response.status === 400) {
      const detail = await this.extractProblemDetail(response);
      throw new BadRequestException(detail ?? 'Invalid job identifier');
    }

    if (!response.ok || !response.body) {
      throw new BadGatewayException('Processing service failed to open error report stream');
    }

    return Readable.fromWeb(response.body as unknown as NodeWebReadableStream<Uint8Array>);
  }

  private async extractProblemDetail(response: Response): Promise<string | null> {
    try {
      const body = (await response.json()) as Record<string, unknown>;
      return typeof body['detail'] === 'string' && body['detail'].length > 0
        ? body['detail']
        : null;
    } catch {
      return null;
    }
  }
}
