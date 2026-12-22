import type { RowFieldError } from '@bankrec/contracts';
import { MAX_BIGINT, MIN_BIGINT, parseTransactionAmount } from './amount.js';
import { parseTransactionContent } from './content.js';
import { parseTransactionDate } from './date.js';
import { parseTransactionType } from './type.js';
import type { RawRow, RowValidationResult } from './types.js';

/**
 * Pure domain row validator per docs/instruction.md §6.1.
 * Evaluates every field and collects ALL errors in one pass.
 */
export function validateRow(row: RawRow): RowValidationResult {
  const errors: RowFieldError[] = [];

  const dateResult = parseTransactionDate(row.cells.date);
  if (!dateResult.ok) {
    errors.push(dateResult.error);
  }

  const contentResult = parseTransactionContent(row.cells.content);
  if (!contentResult.ok) {
    errors.push(contentResult.error);
  }

  const amountResult = parseTransactionAmount(row.cells.amount);
  if (!amountResult.ok) {
    errors.push(amountResult.error);
  }

  const typeResult = parseTransactionType(row.cells.type);
  if (!typeResult.ok) {
    errors.push(typeResult.error);
  }

  let signedAmount: bigint | null = null;
  if (amountResult.ok && typeResult.ok) {
    if (amountResult.explicitSign === '+' && typeResult.type === 'WITHDRAW') {
      errors.push({
        field: 'amount',
        code: 'SIGN_TYPE_MISMATCH',
        message: 'Positive (+) amount cannot be paired with Withdraw',
      });
    } else if (amountResult.explicitSign === '-' && typeResult.type === 'DEPOSIT') {
      errors.push({
        field: 'amount',
        code: 'SIGN_TYPE_MISMATCH',
        message: 'Negative (-) amount cannot be paired with Deposit',
      });
    } else {
      const candidate =
        typeResult.type === 'DEPOSIT' ? amountResult.magnitude : -amountResult.magnitude;
      if (candidate > MAX_BIGINT || candidate < MIN_BIGINT) {
        errors.push({
          field: 'amount',
          code: 'INVALID_AMOUNT',
          message: 'Signed amount exceeds PostgreSQL bigint range',
        });
      } else {
        signedAmount = candidate;
      }
    }
  }

  if (
    errors.length > 0 ||
    !dateResult.ok ||
    !contentResult.ok ||
    !typeResult.ok ||
    signedAmount === null
  ) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    transaction: {
      sheetNo: row.sheetNo,
      rowNo: row.rowNo,
      occurredAt: dateResult.occurredAt,
      occurredAtIso: dateResult.occurredAtIso,
      content: contentResult.content,
      amount: signedAmount,
      type: typeResult.type,
    },
  };
}
