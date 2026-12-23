import type { RowFieldError } from '@bankrec/contracts';
import type { ValidatedTransaction } from '../../domain/index.js';

export const BATCH_WRITER_TOKEN = Symbol('BATCH_WRITER');

export interface RowErrorRecord {
  readonly sheetNo: number;
  readonly sheetName: string | null;
  readonly rowNo: number;
  readonly rawData: Record<string, unknown>;
  readonly errors: readonly RowFieldError[];
}

export interface BatchWriteInput {
  readonly jobId: string;
  readonly workerId: string;
  readonly expectedSheetNo: number;
  readonly expectedRowNo: number;
  readonly newSheetNo: number;
  readonly newRowNo: number;
  readonly leaseDurationMs: number;
  readonly validRows: readonly ValidatedTransaction[];
  readonly errorRows: readonly RowErrorRecord[];
}

export interface BatchWriteResult {
  readonly validRows: number;
  readonly invalidRows: number;
  readonly lastSheetNo: number;
  readonly lastRowNo: number;
}

export interface BatchWriterPort {
  writeBatch(input: BatchWriteInput): Promise<BatchWriteResult>;
}
