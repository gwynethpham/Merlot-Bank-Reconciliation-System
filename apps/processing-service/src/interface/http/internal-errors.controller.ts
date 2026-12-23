import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  Optional,
  Param,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AppLoggerService } from '@bankrec/common';
import type { Response } from 'express';
import { z } from 'zod';
import {
  ROW_ERRORS_READER_TOKEN,
  decodeErrorCursor,
  type RowErrorsReader,
} from '../../infrastructure/postgres/row-errors.reader.js';
import { InternalTokenGuard } from './internal-token.guard.js';

const JobIdParamSchema = z.uuid();
const LimitQuerySchema = z.coerce.number().int().min(1).max(1000).default(100);

function waitForDrainOrClose(res: Response, abortController: AbortController): Promise<void> {
  if (abortController.signal.aborted || res.destroyed) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const onDone = (): void => {
      res.off('drain', onDone);
      res.off('close', onDone);
      resolve();
    };
    res.once('drain', onDone);
    res.once('close', onDone);
  });
}

@Controller('internal/jobs')
@UseGuards(InternalTokenGuard)
export class InternalErrorsController {
  constructor(
    @Inject(ROW_ERRORS_READER_TOKEN) private readonly reader: RowErrorsReader,
    @Optional() @Inject(AppLoggerService) private readonly logger?: AppLoggerService,
  ) {}

  @Get(':jobId/errors')
  async getJobErrors(
    @Param('jobId') rawJobId: string,
    @Query('cursor') rawCursor: string | undefined,
    @Query('limit') rawLimit: string | undefined,
    @Query('stream') streamMode: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const parsedJobId = JobIdParamSchema.safeParse(rawJobId);
    if (!parsedJobId.success) {
      throw new BadRequestException('jobId must be a valid UUID');
    }
    const jobId = parsedJobId.data;

    if (streamMode !== undefined && streamMode !== '' && streamMode !== 'ndjson') {
      throw new BadRequestException('Unsupported stream mode; expected "ndjson"');
    }

    if (streamMode === 'ndjson') {
      const abortController = new AbortController();
      const onClose = (): void => {
        abortController.abort();
      };
      res.once('close', onClose);

      const iterator = this.reader
        .streamByJobId(jobId, { signal: abortController.signal })
        [Symbol.asyncIterator]();
      let streamFailed = false;

      try {
        // Pull the first step BEFORE flushing HTTP 200 headers so DB connection/query errors
        // propagate to ProblemDetailsExceptionFilter and return 500 application/problem+json.
        let step = await iterator.next();

        res.status(200);
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.flushHeaders();

        while (!step.done) {
          if (abortController.signal.aborted || res.destroyed) {
            break;
          }
          const line = `${JSON.stringify(step.value)}\n`;
          if (!res.write(line)) {
            await waitForDrainOrClose(res, abortController);
          }
          if (abortController.signal.aborted || res.destroyed) {
            break;
          }
          step = await iterator.next();
        }
      } catch (err: unknown) {
        streamFailed = true;
        if (!res.headersSent) {
          throw err;
        }
        // Headers are already sent: log sanitized error and abruptly destroy the stream
        // so the downstream proxy/client detects truncation instead of clean EOF 200.
        this.logger?.error(
          {
            event: 'internal_errors_ndjson_stream_error',
            jobId,
            errorName: err instanceof Error ? err.name : typeof err,
          },
          undefined,
          InternalErrorsController.name,
        );
        if (!res.destroyed) {
          res.destroy(err instanceof Error ? err : new Error('Stream read error'));
        }
      } finally {
        res.off('close', onClose);
        await iterator.return?.().catch(() => undefined);
        if (!streamFailed && !res.writableEnded && !res.destroyed) {
          res.end();
        }
      }
      return;
    }

    const parsedLimit = LimitQuerySchema.safeParse(rawLimit);
    if (!parsedLimit.success) {
      throw new BadRequestException('limit must be an integer between 1 and 1000');
    }

    let cursor = undefined;
    if (rawCursor !== undefined && rawCursor !== '') {
      const decoded = decodeErrorCursor(rawCursor);
      if (!decoded) {
        throw new BadRequestException('Invalid cursor');
      }
      cursor = decoded;
    }

    const page = await this.reader.listPage(jobId, {
      ...(cursor ? { cursor } : {}),
      limit: parsedLimit.data,
    });

    res.status(200).json({
      jobId,
      items: page.items,
      limit: parsedLimit.data,
      nextCursor: page.nextCursor,
    });
  }
}
