import 'reflect-metadata';
import { Writable } from 'node:stream';
import {
  BadRequestException,
  Controller,
  Get,
  InternalServerErrorException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  LoggingModule,
  PROBLEM_JSON_CONTENT_TYPE,
  ProblemDetailsExceptionFilter,
} from '../index.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Controller('test-errors')
class TestErrorsController {
  @Get('bad-request')
  badRequest(): never {
    throw new BadRequestException({
      type: 'https://bankrec.example/problems/invalid-file',
      title: 'Invalid File',
      message: 'Missing required file field',
      errors: [{ field: 'file', code: 'REQUIRED' }],
    });
  }

  @Get('unauthorized')
  unauthorized(): never {
    throw new UnauthorizedException('Missing bearer token');
  }

  @Get('unprocessable')
  unprocessable(): never {
    throw new UnprocessableEntityException('Idempotency-Key reused with different checksum');
  }

  @Get('http-500')
  http500(): never {
    throw new InternalServerErrorException('pg password=topsecret leaked');
  }

  @Get('boom')
  boom(): never {
    throw new Error('INTERNAL_SECRET_PASSWORD_12345');
  }
}

describe('ProblemDetailsExceptionFilter (RFC 9457)', () => {
  it('AC-12: formats HttpExceptions and 5xx errors as application/problem+json without leaking internal details (R-2, R-8)', async () => {
    const loggedLines: string[] = [];
    const sink = new Writable({
      write(chunk, _encoding, callback) {
        loggedLines.push(chunk.toString());
        callback();
      },
    });

    const moduleRef = await Test.createTestingModule({
      imports: [
        LoggingModule.forRoot({ service: 'test-service', level: 'error', destination: sink }),
      ],
      controllers: [TestErrorsController],
      providers: [
        {
          provide: APP_FILTER,
          useClass: ProblemDetailsExceptionFilter,
        },
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    const correlationId = '99999999-9999-4999-8999-999999999999';

    try {
      const badRes = await request(app.getHttpServer())
        .get('/test-errors/bad-request')
        .set('x-correlation-id', correlationId)
        .expect(400);

      expect(badRes.headers['content-type']).toContain(PROBLEM_JSON_CONTENT_TYPE);
      expect(badRes.body).toEqual({
        type: 'https://bankrec.example/problems/invalid-file',
        title: 'Invalid File',
        status: 400,
        detail: 'Missing required file field',
        instance: '/test-errors/bad-request',
        correlationId,
        errors: [{ field: 'file', code: 'REQUIRED' }],
      });

      const unauthRes = await request(app.getHttpServer())
        .get('/test-errors/unauthorized')
        .expect(401);
      expect(unauthRes.headers['content-type']).toContain(PROBLEM_JSON_CONTENT_TYPE);
      expect(unauthRes.body).toMatchObject({
        type: 'about:blank',
        title: 'Unauthorized',
        status: 401,
        detail: 'Missing bearer token',
        instance: '/test-errors/unauthorized',
      });

      const unprocRes = await request(app.getHttpServer())
        .get('/test-errors/unprocessable')
        .expect(422);
      expect(unprocRes.headers['content-type']).toContain(PROBLEM_JSON_CONTENT_TYPE);
      expect(unprocRes.body.status).toBe(422);

      // R-2: 5xx HttpException must not leak internal message and must log server-side
      const http500Res = await request(app.getHttpServer())
        .get('/test-errors/http-500')
        .set('x-correlation-id', correlationId)
        .expect(500);
      expect(http500Res.headers['content-type']).toContain(PROBLEM_JSON_CONTENT_TYPE);
      expect(http500Res.body).toEqual({
        type: 'about:blank',
        title: 'Internal Server Error',
        status: 500,
        detail: 'An unexpected error occurred',
        instance: '/test-errors/http-500',
        correlationId,
      });
      expect(JSON.stringify(http500Res.body)).not.toContain('topsecret');
      expect(loggedLines.join('')).toContain('http_server_exception');

      // Unknown Error must not leak details
      const boomRes = await request(app.getHttpServer())
        .get('/test-errors/boom')
        .set('x-correlation-id', correlationId)
        .expect(500);
      expect(boomRes.headers['content-type']).toContain(PROBLEM_JSON_CONTENT_TYPE);
      expect(boomRes.body).toEqual({
        type: 'about:blank',
        title: 'Internal Server Error',
        status: 500,
        detail: 'An unexpected error occurred',
        instance: '/test-errors/boom',
        correlationId,
      });
      expect(JSON.stringify(boomRes.body)).not.toContain('INTERNAL_SECRET_PASSWORD_12345');

      // R-8: Oversized or invalid X-Correlation-Id must be replaced by a safe generated UUID
      const oversizedHeader = 'a'.repeat(300);
      const invalidHeaderRes = await request(app.getHttpServer())
        .get('/test-errors/unauthorized')
        .set('x-correlation-id', oversizedHeader)
        .expect(401);
      expect(invalidHeaderRes.headers['x-correlation-id']).toMatch(UUID_REGEX);
      expect(invalidHeaderRes.body.correlationId).toBe(
        invalidHeaderRes.headers['x-correlation-id'],
      );
      expect(invalidHeaderRes.body.correlationId).not.toBe(oversizedHeader);
    } finally {
      await app.close();
    }
  });
});
