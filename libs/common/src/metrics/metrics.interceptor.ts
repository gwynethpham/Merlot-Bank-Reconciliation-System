import {
  type CallHandler,
  type ExecutionContext,
  Inject,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { type Observable, tap } from 'rxjs';
import { MetricsService } from './metrics.service.js';

function resolveNormalizedRoute(req: Request): string {
  const routeObj = req.route as { path?: unknown } | undefined;
  const routePath = typeof routeObj?.path === 'string' ? routeObj.path : undefined;
  if (routePath) {
    const base = req.baseUrl || '';
    const combined = `${base}${routePath}`;
    return combined.startsWith('/') ? combined : `/${combined}`;
  }
  return 'unmatched';
}

@Injectable()
export class MetricsInterceptor implements NestInterceptor {
  constructor(@Inject(MetricsService) private readonly metricsService: MetricsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const route = resolveNormalizedRoute(req);

    // Avoid self-referential noise from Prometheus scrapes of /metrics itself.
    if (route === '/metrics') {
      return next.handle();
    }

    const startedAt = performance.now();
    const record = (statusOverride?: number): void => {
      const durationSeconds = (performance.now() - startedAt) / 1000;
      const statusCode = statusOverride ?? res.statusCode ?? 200;
      this.metricsService.recordHttpRequest(req.method, route, statusCode, durationSeconds);
    };

    return next.handle().pipe(
      tap({
        next: () => record(),
        error: (err: unknown) => {
          const status =
            typeof err === 'object' &&
            err !== null &&
            'getStatus' in err &&
            typeof (err as { getStatus?: unknown }).getStatus === 'function'
              ? (err as { getStatus: () => number }).getStatus()
              : 500;
          record(status);
        },
      }),
    );
  }
}
