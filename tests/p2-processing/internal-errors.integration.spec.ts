import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { ErrorRowDto } from '@bankrec/contracts';
import { LoggingModule, ProblemDetailsExceptionFilter } from '@bankrec/common';
import type { Pool } from 'pg';
import request from 'supertest';
import {
  ROW_ERRORS_READER_TOKEN,
  RowErrorsReader,
} from '../../apps/processing-service/src/infrastructure/postgres/row-errors.reader.js';
import { InternalErrorsController } from '../../apps/processing-service/src/interface/http/internal-errors.controller.js';
import {
  INTERNAL_TOKEN_VALUE,
  InternalTokenGuard,
} from '../../apps/processing-service/src/interface/http/internal-token.guard.js';
import { cleanupJobData, createLedgerTestPool, newJobId } from './test-helpers.js';

const TEST_INTERNAL_TOKEN = 'test-internal-secret-token-for-p2-09';

describe('P2-09 Internal Streamed Errors Endpoint (X-Internal-Token)', () => {
  let app: INestApplication;
  let pool: Pool;
  let jobId: string;
  const createdJobIds: string[] = [];

  beforeAll(async () => {
    pool = createLedgerTestPool();
    jobId = newJobId();
    createdJobIds.push(jobId);

    await pool.query(
      `INSERT INTO ledger.processing_jobs (job_id, file_name, status, attempt, command_message_id)
       VALUES ($1, 'errors.xlsx', 'COMPLETED_WITH_ERRORS', 1, $2)`,
      [jobId, randomUUID()],
    );

    const rowsToSeed = [
      { sheetNo: 2, sheetName: 'Feb', rowNo: 4 },
      { sheetNo: 1, sheetName: 'Jan', rowNo: 5 },
      { sheetNo: 1, sheetName: 'Jan', rowNo: 2 },
      { sheetNo: 2, sheetName: 'Feb', rowNo: 2 },
      { sheetNo: 1, sheetName: 'Jan', rowNo: 9 },
    ];
    for (const r of rowsToSeed) {
      await pool.query(
        `INSERT INTO ledger.row_errors (job_id, sheet_no, sheet_name, row_no, raw_data, errors)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`,
        [
          jobId,
          r.sheetNo,
          r.sheetName,
          r.rowNo,
          JSON.stringify({
            date: '31/02/2020',
            content: `err-${r.sheetNo}-${r.rowNo}`,
            amount: '0',
            type: 'Deposit',
          }),
          JSON.stringify([
            { field: 'date', code: 'INVALID_DATE', message: 'Invalid calendar date' },
          ]),
        ],
      );
    }

    const moduleRef = await Test.createTestingModule({
      imports: [LoggingModule.forRoot({ service: 'processing-service-test', level: 'silent' })],
      controllers: [InternalErrorsController],
      providers: [
        { provide: APP_FILTER, useClass: ProblemDetailsExceptionFilter },
        { provide: INTERNAL_TOKEN_VALUE, useValue: TEST_INTERNAL_TOKEN },
        InternalTokenGuard,
        { provide: ROW_ERRORS_READER_TOKEN, useValue: new RowErrorsReader(pool) },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await cleanupJobData(pool, createdJobIds);
    await pool.end();
  });

  it('AC-21: rejects missing or invalid X-Internal-Token with 401 problem+json and invalid params with 400', async () => {
    const missingToken = await request(app.getHttpServer()).get(`/internal/jobs/${jobId}/errors`);
    expect(missingToken.status).toBe(401);
    expect(missingToken.headers['content-type']).toContain('application/problem+json');

    const wrongToken = await request(app.getHttpServer())
      .get(`/internal/jobs/${jobId}/errors`)
      .set('X-Internal-Token', 'wrong-token');
    expect(wrongToken.status).toBe(401);
    expect(wrongToken.headers['content-type']).toContain('application/problem+json');

    const badJobId = await request(app.getHttpServer())
      .get('/internal/jobs/not-a-uuid/errors')
      .set('X-Internal-Token', TEST_INTERNAL_TOKEN);
    expect(badJobId.status).toBe(400);
    expect(badJobId.headers['content-type']).toContain('application/problem+json');

    const badCursor = await request(app.getHttpServer())
      .get(`/internal/jobs/${jobId}/errors?cursor=!!!invalid!!!`)
      .set('X-Internal-Token', TEST_INTERNAL_TOKEN);
    expect(badCursor.status).toBe(400);
  });

  it('AC-21: returns all error rows in (sheet_no, row_no) order via keyset JSON pagination and cursor-backed NDJSON stream', async () => {
    const expectedOrder = ['1:2', '1:5', '1:9', '2:2', '2:4'];

    // 1. Keyset JSON pagination with limit=2
    const pagedItems: ErrorRowDto[] = [];
    let cursor: string | null = null;
    let pages = 0;

    do {
      const qs = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : '?limit=2';
      const res = await request(app.getHttpServer())
        .get(`/internal/jobs/${jobId}/errors${qs}`)
        .set('X-Internal-Token', TEST_INTERNAL_TOKEN);
      expect(res.status).toBe(200);
      const body = res.body as {
        jobId: string;
        items: ErrorRowDto[];
        limit: number;
        nextCursor: string | null;
      };
      expect(body.jobId).toBe(jobId);
      pagedItems.push(...body.items);
      cursor = body.nextCursor;
      pages += 1;
    } while (cursor !== null);

    expect(pages).toBe(3);
    expect(pagedItems.map((r) => `${r.sheetNo}:${r.rowNo}`)).toEqual(expectedOrder);

    // 2. Cursor-backed NDJSON stream mode
    const streamRes = await request(app.getHttpServer())
      .get(`/internal/jobs/${jobId}/errors?stream=ndjson`)
      .set('X-Internal-Token', TEST_INTERNAL_TOKEN);

    expect(streamRes.status).toBe(200);
    expect(streamRes.headers['content-type']).toContain('application/x-ndjson');

    const lines = streamRes.text
      .trim()
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as ErrorRowDto);

    expect(lines.map((r) => `${r.sheetNo}:${r.rowNo}`)).toEqual(expectedOrder);
    expect(lines[0]?.errors[0]?.code).toBe('INVALID_DATE');
  });

  it('R-3: returns 500 problem+json when NDJSON stream fails before first row and destroys socket cleanly on mid-stream error', async () => {
    // 1. Pre-header DB failure -> must return 500 application/problem+json (not HTTP 200 empty stream).
    const preFailReader = {
      listPage: async () => ({ items: [], nextCursor: null }),
      streamByJobId(): AsyncIterable<ErrorRowDto> {
        return {
          [Symbol.asyncIterator]: () => ({
            next: () => Promise.reject(new Error('DB connection refused before first row')),
          }),
        };
      },
    };
    const preFailModule = await Test.createTestingModule({
      imports: [LoggingModule.forRoot({ service: 'processing-service-test', level: 'silent' })],
      controllers: [InternalErrorsController],
      providers: [
        { provide: APP_FILTER, useClass: ProblemDetailsExceptionFilter },
        { provide: INTERNAL_TOKEN_VALUE, useValue: TEST_INTERNAL_TOKEN },
        InternalTokenGuard,
        { provide: ROW_ERRORS_READER_TOKEN, useValue: preFailReader },
      ],
    }).compile();
    const preFailApp = preFailModule.createNestApplication();
    await preFailApp.init();

    try {
      const res = await request(preFailApp.getHttpServer())
        .get(`/internal/jobs/${jobId}/errors?stream=ndjson`)
        .set('X-Internal-Token', TEST_INTERNAL_TOKEN);
      expect(res.status).toBe(500);
      expect(res.headers['content-type']).toContain('application/problem+json');
    } finally {
      await preFailApp.close();
    }

    // 2. Mid-stream failure after row 1 -> must abruptly terminate stream (not clean 200 EOF or ERR_HTTP_HEADERS_SENT).
    const midFailReader = {
      listPage: async () => ({ items: [], nextCursor: null }),
      async *streamByJobId(): AsyncIterable<ErrorRowDto> {
        yield {
          sheetNo: 1,
          sheetName: 'Jan',
          rowNo: 2,
          rawData: { date: 'bad' },
          errors: [{ field: 'date', code: 'INVALID_DATE', message: 'bad' }],
        };
        throw new Error('DB cursor aborted mid-stream');
      },
    };
    const midFailModule = await Test.createTestingModule({
      imports: [LoggingModule.forRoot({ service: 'processing-service-test', level: 'silent' })],
      controllers: [InternalErrorsController],
      providers: [
        { provide: APP_FILTER, useClass: ProblemDetailsExceptionFilter },
        { provide: INTERNAL_TOKEN_VALUE, useValue: TEST_INTERNAL_TOKEN },
        InternalTokenGuard,
        { provide: ROW_ERRORS_READER_TOKEN, useValue: midFailReader },
      ],
    }).compile();
    const midFailApp = midFailModule.createNestApplication();
    await midFailApp.init();

    try {
      await expect(
        request(midFailApp.getHttpServer())
          .get(`/internal/jobs/${jobId}/errors?stream=ndjson`)
          .set('X-Internal-Token', TEST_INTERNAL_TOKEN),
      ).rejects.toThrow();
    } finally {
      await midFailApp.close();
    }
  });
});
