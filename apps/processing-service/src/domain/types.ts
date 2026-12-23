import type { RowFieldError } from '@bankrec/contracts';

export type CellKind = 'text' | 'number' | 'date' | 'empty';

export interface RawCell {
  readonly kind: CellKind;
  readonly value: string | number | Date | null | undefined;
  readonly rawText: string;
  readonly date1904?: boolean;
}

export interface RawRowCells {
  readonly date: RawCell;
  readonly content: RawCell;
  readonly amount: RawCell;
  readonly type: RawCell;
}

export interface RawRow {
  readonly sheetNo: number;
  readonly sheetName: string | null;
  readonly rowNo: number;
  readonly cells: RawRowCells;
  readonly rawData: Record<string, unknown>;
}

export type TransactionType = 'DEPOSIT' | 'WITHDRAW';

export interface ValidatedTransaction {
  readonly sheetNo: number;
  readonly rowNo: number;
  readonly occurredAt: Date;
  readonly occurredAtIso: string;
  readonly content: string;
  readonly amount: bigint;
  readonly type: TransactionType;
}

export type RowValidationResult =
  | { readonly ok: true; readonly transaction: ValidatedTransaction }
  | { readonly ok: false; readonly errors: readonly RowFieldError[] };
