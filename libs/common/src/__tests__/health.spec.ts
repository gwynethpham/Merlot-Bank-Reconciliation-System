import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  createPostgresHealthIndicator,
  createS3HealthIndicator,
  HealthModule,
  type HealthIndicator,
} from '../index.js';

describe('HealthModule (/health/live and /health/ready)', () => {
  it('AC-11: returns 200 on /health/live and /health/ready when all dependencies are healthy', async () => {
    const pgIndicator = createPostgresHealthIndicator({
      async query() {
        return { rows: [{ '?column?': 1 }] };
      },
    });
    const s3Indicator = createS3HealthIndicator(
      {
        send: async () => ({}),
      } as unknown as Parameters<typeof createS3HealthIndicator>[0],
      'bankrec-imports',
    );

    const moduleRef = await Test.createTestingModule({
      imports: [HealthModule.forRoot({ indicators: [pgIndicator, s3Indicator] })],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    try {
      const liveRes = await request(app.getHttpServer()).get('/health/live').expect(200);
      expect(liveRes.body).toEqual({ status: 'ok' });

      const readyRes = await request(app.getHttpServer()).get('/health/ready').expect(200);
      expect(readyRes.body).toEqual({
        status: 'ok',
        checks: {
          postgres: { status: 'up' },
          s3: { status: 'up' },
        },
      });
    } finally {
      await app.close();
    }
  });

  it('AC-11: returns sanitized 503 on /health/ready without leaking internal host/driver details while /health/live stays 200 (R-3)', async () => {
    const failingPostgres = createPostgresHealthIndicator({
      async query() {
        throw new Error('ECONNREFUSED 127.0.0.1:5432 password=secret');
      },
    });
    const slowS3 = createS3HealthIndicator(
      {
        send: () => new Promise(() => undefined),
      } as unknown as Parameters<typeof createS3HealthIndicator>[0],
      'bankrec-imports',
      { timeoutMs: 25 },
    );
    const throwingCustom: HealthIndicator = {
      name: 'custom-broker',
      async check() {
        throw new Error('amqp://internal-host:5672 rejected');
      },
    };
    const healthyCustom: HealthIndicator = {
      name: 'rabbitmq',
      async check() {
        return { status: 'up' };
      },
    };

    const moduleRef = await Test.createTestingModule({
      imports: [
        HealthModule.forRoot({
          indicators: [failingPostgres, slowS3, throwingCustom, healthyCustom],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    try {
      const liveRes = await request(app.getHttpServer()).get('/health/live').expect(200);
      expect(liveRes.body).toEqual({ status: 'ok' });

      const readyRes = await request(app.getHttpServer()).get('/health/ready').expect(503);
      expect(readyRes.body).toEqual({
        status: 'error',
        checks: {
          postgres: { status: 'down', message: 'Dependency unavailable' },
          s3: { status: 'down', message: 'Health check timed out' },
          'custom-broker': { status: 'down', message: 'Dependency unavailable' },
          rabbitmq: { status: 'up' },
        },
      });
      const serialized = JSON.stringify(readyRes.body);
      expect(serialized).not.toContain('127.0.0.1:5432');
      expect(serialized).not.toContain('ECONNREFUSED');
      expect(serialized).not.toContain('internal-host');
      expect(serialized).not.toContain('password=secret');
    } finally {
      await app.close();
    }
  });
});
