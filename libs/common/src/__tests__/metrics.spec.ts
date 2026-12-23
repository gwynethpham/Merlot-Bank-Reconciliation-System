import 'reflect-metadata';
import { Controller, Get } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  BaseServiceEnvSchema,
  JWT_AUTH_OPTIONS_TOKEN,
  JwtAuthGuard,
  MetricsModule,
  MetricsService,
  ProblemDetailsExceptionFilter,
  Public,
  parseConfig,
} from '../index.js';

@Controller('v1/sample')
class SampleProbeController {
  @Get(':id')
  @Public()
  getItem(): { ok: boolean } {
    return { ok: true };
  }
}

describe('MetricsModule (P6-04 — Prometheus /metrics)', () => {
  it('AC-8: serves Prometheus text exposition on GET /metrics even under active global JwtAuthGuard and records normalized HTTP routes', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MetricsModule.forRoot({
          service: 'import-service',
          collectDefaultMetrics: false,
        }),
      ],
      controllers: [SampleProbeController],
      providers: [
        { provide: APP_FILTER, useClass: ProblemDetailsExceptionFilter },
        {
          provide: JWT_AUTH_OPTIONS_TOKEN,
          useValue: {
            authDisabled: false,
            getKey: async () => {
              throw new Error('Should not be called for @Public /metrics');
            },
          },
        },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    try {
      await request(app.getHttpServer()).get('/v1/sample/job-12345').expect(200);

      const res = await request(app.getHttpServer()).get('/metrics').expect(200);
      expect(res.headers['content-type']).toContain('text/plain');
      expect(res.text).toContain('bankrec_http_requests_total');
      expect(res.text).toContain('bankrec_http_request_duration_seconds');
      expect(res.text).toContain('service="import-service"');
      // Route label uses normalized Express path template (never raw job ID)
      expect(res.text).toContain('route="/v1/sample/:id"');
      expect(res.text).not.toContain('job-12345');
    } finally {
      await app.close();
    }
  });

  it('AC-9: rejects GET /metrics with 401 problem+json when internalToken is set and X-Internal-Token is missing or wrong, and accepts exact token', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MetricsModule.forRoot({
          service: 'processing-service',
          collectDefaultMetrics: false,
          internalToken: 'metrics-scrape-secret-123',
        }),
      ],
      providers: [{ provide: APP_FILTER, useClass: ProblemDetailsExceptionFilter }],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    try {
      const missingRes = await request(app.getHttpServer()).get('/metrics').expect(401);
      expect(missingRes.headers['content-type']).toContain('application/problem+json');

      const wrongRes = await request(app.getHttpServer())
        .get('/metrics')
        .set('X-Internal-Token', 'wrong-token')
        .expect(401);
      expect(wrongRes.headers['content-type']).toContain('application/problem+json');

      const okRes = await request(app.getHttpServer())
        .get('/metrics')
        .set('X-Internal-Token', 'metrics-scrape-secret-123')
        .expect(200);
      expect(okRes.headers['content-type']).toContain('text/plain');
      expect(okRes.text).toContain('bankrec_import_job_duration_seconds');
      expect(okRes.text).not.toContain('metrics-scrape-secret-123');
    } finally {
      await app.close();
    }
  });

  it('AC-12: isolates Prometheus registries per MetricsService instance and clears cleanly on shutdown', async () => {
    const svcA = new MetricsService({
      service: 'service-a',
      collectDefaultMetrics: true,
    });
    const svcB = new MetricsService({
      service: 'service-b',
      collectDefaultMetrics: false,
    });

    svcA.incDlqMessages('import.commands.dlq', 2);
    svcB.incRowsProcessed('csv', 'valid', 5);

    const textA = await svcA.getMetricsText();
    const textB = await svcB.getMetricsText();

    expect(textA).toContain('service="service-a"');
    expect(textA).toContain('process_cpu_');
    expect(textA).not.toContain('service="service-b"');

    expect(textB).toContain('service="service-b"');
    expect(textB).toContain(
      'bankrec_import_rows_processed_total{file_type="csv",outcome="valid",service="service-b"} 5',
    );
    expect(textB).not.toContain('service="service-a"');

    expect(() => svcA.onApplicationShutdown()).not.toThrow();
    expect(() => svcB.onApplicationShutdown()).not.toThrow();

    const afterClear = await svcA.getMetricsText();
    expect(afterClear.trim()).toBe('');
  });

  it('R-13: BaseServiceEnvSchema treats empty or whitespace METRICS_INTERNAL_TOKEN as undefined', () => {
    const emptyCfg = parseConfig(BaseServiceEnvSchema, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      METRICS_INTERNAL_TOKEN: '   ',
    });
    expect(emptyCfg.METRICS_INTERNAL_TOKEN).toBeUndefined();

    const setCfg = parseConfig(BaseServiceEnvSchema, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      METRICS_INTERNAL_TOKEN: '  scrape-secret  ',
    });
    expect(setCfg.METRICS_INTERNAL_TOKEN).toBe('scrape-secret');
  });
});
