export type UnrecoverableFileErrorCode =
  'INVALID_HEADER' | 'UNSUPPORTED_FILE_TYPE' | 'ZIP_BOMB_DETECTED' | 'CORRUPT_FILE';

export class UnrecoverableFileError extends Error {
  public readonly code: UnrecoverableFileErrorCode;

  constructor(code: UnrecoverableFileErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'UnrecoverableFileError';
    this.code = code;
  }
}

export class LeaseLostError extends Error {
  public readonly jobId: string;
  public readonly workerId: string;

  constructor(jobId: string, workerId: string) {
    super(`Processing lease lost for job ${jobId} (worker ${workerId})`);
    this.name = 'LeaseLostError';
    this.jobId = jobId;
    this.workerId = workerId;
  }
}
