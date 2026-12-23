import type { ImportFileType, ImportRowOutcome, ImportTerminalStatus } from '@bankrec/common';

export const PROCESSING_METRICS_TOKEN = Symbol('PROCESSING_METRICS');

export interface ProcessingMetricsPort {
  observeJobDuration(
    fileType: ImportFileType,
    status: ImportTerminalStatus,
    durationSeconds: number,
  ): void;
  incRowsProcessed(fileType: ImportFileType, outcome: ImportRowOutcome, count: number): void;
  setRowsPerSecond(fileType: ImportFileType, rowsPerSecond: number): void;
  observeBatchDuration(fileType: ImportFileType, durationSeconds: number): void;
  incDlqMessages(queue: string, count?: number): void;
  incDlqDepth(queue: string, delta?: number): void;
}
