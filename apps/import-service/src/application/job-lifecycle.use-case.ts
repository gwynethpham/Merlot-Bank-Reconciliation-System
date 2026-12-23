import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AppLoggerService } from '@bankrec/common';
import type { JobStatusDto } from '@bankrec/contracts';
import { toJobStatusDto } from '../domain/job-state.js';
import {
  IMPORT_JOB_REPOSITORY_TOKEN,
  type ImportJobRepositoryPort,
  type LifecycleTransitionResult,
} from './ports/import-job.repository.port.js';

export interface LifecycleResponse {
  readonly statusCode: 200 | 202;
  readonly body: JobStatusDto;
}

@Injectable()
export class JobLifecycleUseCase {
  constructor(
    @Inject(IMPORT_JOB_REPOSITORY_TOKEN)
    private readonly repo: ImportJobRepositoryPort,
    @Inject(AppLoggerService) private readonly logger: AppLoggerService,
  ) {}

  async getStatus(jobId: string, uploadedBy: string): Promise<JobStatusDto> {
    const job = await this.repo.findByIdForOwner(jobId, uploadedBy);
    if (!job) {
      throw new NotFoundException(`Import job ${jobId} not found`);
    }
    return toJobStatusDto(job);
  }

  async confirm(jobId: string, uploadedBy: string): Promise<LifecycleResponse> {
    const result = await this.repo.confirmJob(jobId, uploadedBy);
    return this.unwrapTransition(result, jobId, 'confirm', 202);
  }

  async cancel(jobId: string, uploadedBy: string): Promise<LifecycleResponse> {
    const result = await this.repo.cancelJob(jobId, uploadedBy);
    return this.unwrapTransition(result, jobId, 'cancel', 200);
  }

  async retry(jobId: string, uploadedBy: string): Promise<LifecycleResponse> {
    const result = await this.repo.retryJob(jobId, uploadedBy);
    return this.unwrapTransition(result, jobId, 'retry', 202);
  }

  private unwrapTransition(
    result: LifecycleTransitionResult,
    jobId: string,
    action: 'confirm' | 'cancel' | 'retry',
    transitionStatusCode: 200 | 202,
  ): LifecycleResponse {
    if (result.outcome === 'not_found') {
      throw new NotFoundException(`Import job ${jobId} not found`);
    }
    if (result.outcome === 'invalid_state') {
      throw new ConflictException({
        title: 'Invalid Job State Transition',
        message: result.reason,
      });
    }

    if (result.outcome === 'transitioned') {
      this.logger.log(
        {
          event: `import_job_${action}ed`,
          jobId,
          status: result.job.status,
          attempt: result.job.attempt,
        },
        JobLifecycleUseCase.name,
      );
      return {
        statusCode: transitionStatusCode,
        body: toJobStatusDto(result.job),
      };
    }

    return {
      statusCode: 200,
      body: toJobStatusDto(result.job),
    };
  }
}
