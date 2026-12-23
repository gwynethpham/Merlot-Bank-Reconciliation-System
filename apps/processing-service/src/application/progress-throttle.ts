const ATTEMPT_SEQ_STRIDE = 1_000_000_000_000;

/**
 * Throttles progress events to at most one emission per minIntervalMs (default 1000ms) per job.
 */
export class ProgressThrottle {
  private readonly lastEmittedByJob = new Map<string, number>();

  constructor(
    private readonly minIntervalMs = 1000,
    private readonly now: () => number = () => Date.now(),
  ) {}

  shouldEmit(jobId: string): boolean {
    const current = this.now();
    const last = this.lastEmittedByJob.get(jobId);
    if (last !== undefined && current - last < this.minIntervalMs) {
      return false;
    }
    this.lastEmittedByJob.set(jobId, current);
    return true;
  }

  clear(jobId: string): void {
    this.lastEmittedByJob.delete(jobId);
  }
}

/**
 * Computes a strictly monotonic event sequence number that survives worker crashes,
 * resumes across sheet boundaries, and retries without requiring DB schema changes.
 */
export function computeEventSeq(
  attempt: number,
  totalProcessedRows: number,
  isTerminal = false,
): number {
  return attempt * ATTEMPT_SEQ_STRIDE + totalProcessedRows + (isTerminal ? 1 : 0);
}

/**
 * Returns true if (sheetNo, rowNo) was already committed at or before the checkpoint pair.
 */
export function isAtOrBeforeCheckpoint(
  sheetNo: number,
  rowNo: number,
  checkpointSheetNo: number,
  checkpointRowNo: number,
): boolean {
  if (sheetNo < checkpointSheetNo) {
    return true;
  }
  return sheetNo === checkpointSheetNo && rowNo <= checkpointRowNo;
}
