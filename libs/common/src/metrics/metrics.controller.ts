import { createHash, timingSafeEqual } from 'node:crypto';
import { Controller, Get, Inject, Req, Res, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../auth/auth.decorators.js';
import { MetricsService } from './metrics.service.js';

function tokensMatch(provided: string, expected: string): boolean {
  const providedDigest = createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

/**
 * Internal-only Prometheus scrape endpoint (§12).
 * Edge proxies (ALB and Caddy) only route /oauth/*, /.well-known/*, and /v1/* and return 404 for /metrics.
 * When METRICS_INTERNAL_TOKEN is configured, callers must also send matching X-Internal-Token.
 */
@Controller('metrics')
@Public()
export class MetricsController {
  constructor(@Inject(MetricsService) private readonly metricsService: MetricsService) {}

  @Get()
  async getMetrics(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const expectedToken = this.metricsService.getInternalToken();
    if (expectedToken) {
      const headerValue = req.headers['x-internal-token'];
      const provided = Array.isArray(headerValue) ? headerValue[0] : headerValue;
      if (!provided || !tokensMatch(provided, expectedToken)) {
        throw new UnauthorizedException('Missing or invalid X-Internal-Token for metrics endpoint');
      }
    }

    const body = await this.metricsService.getMetricsText();
    res.setHeader('Content-Type', this.metricsService.getContentType());
    res.status(200);
    return body;
  }
}
