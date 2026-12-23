import { pipeline } from 'node:stream/promises';
import {
  BadRequestException,
  Controller,
  Get,
  Headers,
  HttpException,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  AppLoggerService,
  CurrentPrincipal,
  Scopes,
  getCorrelationId,
  type AuthenticatedPrincipal,
} from '@bankrec/common';
import type { JobStatusDto } from '@bankrec/contracts';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { NdjsonToCsvReportTransform } from '../../application/csv-report.transform.js';
import { JobLifecycleUseCase } from '../../application/job-lifecycle.use-case.js';
import { UploadImportUseCase } from '../../application/upload-import.use-case.js';
import {
  PROCESSING_CLIENT_TOKEN,
  type ProcessingErrorsClientPort,
} from '../../infrastructure/http/processing.client.js';
import type { UploadRateLimiterPort } from './rate-limiter.js';

export const RATE_LIMITER_TOKEN = Symbol('IMPORT_RATE_LIMITER');

const JobIdParamSchema = z.uuid();
const LimitQuerySchema = z.coerce.number().int().min(1).max(1000).default(100);
const IDEMPOTENCY_KEY_REGEX = /^[\x21-\x7e]{1,128}$/;

function parseJobId(rawId: string): string {
  const parsed = JobIdParamSchema.safeParse(rawId);
  if (!parsed.success) {
    throw new BadRequestException('id must be a valid UUID');
  }
  return parsed.data;
}

function parseIdempotencyKey(rawHeader: string | undefined): string | null {
  if (rawHeader === undefined) {
    return null;
  }
  const trimmed = rawHeader.trim();
  if (!IDEMPOTENCY_KEY_REGEX.test(trimmed)) {
    throw new BadRequestException(
      'Idempotency-Key must be 1 to 128 printable non-whitespace ASCII characters',
    );
  }
  return trimmed;
}

@Controller('v1/imports')
export class ImportsController {
  constructor(
    @Inject(UploadImportUseCase) private readonly uploadImport: UploadImportUseCase,
    @Inject(JobLifecycleUseCase) private readonly lifecycle: JobLifecycleUseCase,
    @Inject(PROCESSING_CLIENT_TOKEN)
    private readonly processingClient: ProcessingErrorsClientPort,
    @Inject(RATE_LIMITER_TOKEN) private readonly rateLimiter: UploadRateLimiterPort,
    @Inject(AppLoggerService) private readonly logger: AppLoggerService,
  ) {}

  @Post()
  @Scopes('imports:write')
  async upload(
    @Req() req: Request,
    @Res() res: Response,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Headers('idempotency-key') rawIdempotencyKey: string | undefined,
  ): Promise<void> {
    const decision = await this.rateLimiter.consume(principal.clientId);
    res.setHeader('X-RateLimit-Limit', String(decision.limit));
    res.setHeader('X-RateLimit-Remaining', String(decision.remaining));

    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSeconds));
      throw new HttpException(
        {
          title: 'Too Many Requests',
          message: 'Upload rate limit exceeded for this client; retry later',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const idempotencyKey = parseIdempotencyKey(rawIdempotencyKey);

    const result = await this.uploadImport.execute({
      request: req,
      uploadedBy: principal.clientId,
      idempotencyKey,
    });

    if (result.replayed) {
      res.setHeader('Idempotent-Replayed', 'true');
    }

    res.status(result.statusCode).json(result.body);
  }

  @Get(':id')
  @Scopes('imports:read')
  async getStatus(
    @Param('id') rawId: string,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<JobStatusDto> {
    const jobId = parseJobId(rawId);
    return this.lifecycle.getStatus(jobId, principal.clientId);
  }

  @Post(':id/confirm')
  @Scopes('imports:write')
  async confirm(
    @Param('id') rawId: string,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<JobStatusDto> {
    const jobId = parseJobId(rawId);
    const result = await this.lifecycle.confirm(jobId, principal.clientId);
    res.status(result.statusCode);
    return result.body;
  }

  @Post(':id/cancel')
  @Scopes('imports:write')
  async cancel(
    @Param('id') rawId: string,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<JobStatusDto> {
    const jobId = parseJobId(rawId);
    const result = await this.lifecycle.cancel(jobId, principal.clientId);
    res.status(result.statusCode);
    return result.body;
  }

  @Post(':id/retry')
  @Scopes('imports:write')
  async retry(
    @Param('id') rawId: string,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<JobStatusDto> {
    const jobId = parseJobId(rawId);
    const result = await this.lifecycle.retry(jobId, principal.clientId);
    res.status(result.statusCode);
    return result.body;
  }

  @Get(':id/errors')
  @Scopes('imports:read')
  async getErrors(
    @Param('id') rawId: string,
    @Query('format') rawFormat: string | undefined,
    @Query('cursor') rawCursor: string | undefined,
    @Query('limit') rawLimit: string | undefined,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Res() res: Response,
  ): Promise<void> {
    const jobId = parseJobId(rawId);
    // Verify job exists and belongs to the authenticated client (404 otherwise).
    const job = await this.lifecycle.getStatus(jobId, principal.clientId);

    const format = (rawFormat ?? 'json').toLowerCase();
    if (format !== 'json' && format !== 'csv') {
      throw new BadRequestException('Unsupported format; expected "json" or "csv"');
    }

    const correlationId = getCorrelationId() ?? jobId;

    if (format === 'csv') {
      const abortController = new AbortController();
      const onClose = (): void => {
        abortController.abort();
      };
      res.once('close', onClose);

      try {
        const upstreamStream = await this.processingClient.openErrorsNdjsonStream(jobId, {
          correlationId,
          signal: abortController.signal,
        });

        res.status(200);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="errors-${jobId}.csv"`);
        res.setHeader('Cache-Control', 'no-store');
        res.flushHeaders();

        const csvTransform = new NdjsonToCsvReportTransform();
        await pipeline(upstreamStream, csvTransform, res);
      } catch (err: unknown) {
        if (!res.headersSent) {
          throw err;
        }
        if (!abortController.signal.aborted) {
          this.logger.error(
            {
              event: 'error_csv_stream_failed',
              jobId,
              errorName: err instanceof Error ? err.name : typeof err,
            },
            undefined,
            ImportsController.name,
          );
          if (!res.destroyed) {
            res.destroy(err instanceof Error ? err : new Error('CSV error stream interrupted'));
          }
        }
      } finally {
        res.off('close', onClose);
      }
      return;
    }

    const parsedLimit = LimitQuerySchema.safeParse(rawLimit);
    if (!parsedLimit.success) {
      throw new BadRequestException('limit must be an integer between 1 and 1000');
    }

    const page = await this.processingClient.getErrorsPage(jobId, {
      ...(rawCursor !== undefined && rawCursor.length > 0 ? { cursor: rawCursor } : {}),
      limit: parsedLimit.data,
      correlationId,
    });

    res.status(200).json({
      ...page,
      fileName: job.fileName,
    });
  }
}
