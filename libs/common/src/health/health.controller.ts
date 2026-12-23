import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../auth/auth.decorators.js';
import { HealthService } from './health.service.js';
import type { LivenessResponse, ReadinessResponse } from './health.types.js';

@Controller('health')
@Public()
export class HealthController {
  constructor(@Inject(HealthService) private readonly healthService: HealthService) {}

  @Get('live')
  getLive(): LivenessResponse {
    return this.healthService.checkLiveness();
  }

  @Get('ready')
  async getReady(@Res({ passthrough: true }) res: Response): Promise<ReadinessResponse> {
    const result = await this.healthService.checkReadiness();
    res.status(result.ok ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return result.body;
  }
}
