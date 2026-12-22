import type { RowFieldError } from '@bankrec/contracts';
import type { RawCell, TransactionType } from './types.js';

export type TypeParseResult =
  | { readonly ok: true; readonly type: TransactionType }
  | { readonly ok: false; readonly error: RowFieldError };

function invalidType(message: string): TypeParseResult {
  return {
    ok: false,
    error: { field: 'type', code: 'INVALID_TYPE', message },
  };
}

/**
 * Validates transaction type per docs/instruction.md §6.1:
 * - "Deposit" or "Withdraw", case-insensitive, trimmed.
 */
export function parseTransactionType(cell: RawCell): TypeParseResult {
  if (cell.kind !== 'text' || typeof cell.value !== 'string') {
    return invalidType('Type must be Deposit or Withdraw');
  }

  const normalized = cell.value.trim().toLowerCase();
  if (normalized === 'deposit') {
    return { ok: true, type: 'DEPOSIT' };
  }
  if (normalized === 'withdraw') {
    return { ok: true, type: 'WITHDRAW' };
  }

  return invalidType('Type must be Deposit or Withdraw');
}
