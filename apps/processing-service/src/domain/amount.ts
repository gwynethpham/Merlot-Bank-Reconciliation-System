import type { RowFieldError } from '@bankrec/contracts';
import type { RawCell } from './types.js';

export const MAX_BIGINT = 9223372036854775807n;
export const MIN_BIGINT = -9223372036854775808n;
const MAX_NEGATIVE_MAGNITUDE = 9223372036854775808n;

const GROUPED_VND_PATTERN = /^\d{1,3}(?:\.\d{3})+$/;
const PLAIN_DIGITS_PATTERN = /^\d+$/;

export type ExplicitSign = '+' | '-' | null;

export type AmountParseResult =
  | { readonly ok: true; readonly magnitude: bigint; readonly explicitSign: ExplicitSign }
  | { readonly ok: false; readonly error: RowFieldError };

function invalidAmount(message: string): AmountParseResult {
  return {
    ok: false,
    error: { field: 'amount', code: 'INVALID_AMOUNT', message },
  };
}

/**
 * Parses a VND amount per docs/instruction.md §6.1:
 * - Text: optional leading '+' or '-', followed by digits grouped in threes by '.' (e.g. 100.000, 1.250.000)
 *   or plain digits (e.g. 100000). Zero is invalid. Must fit in PostgreSQL signed bigint.
 * - XLSX numeric cell: accepted only if it is a finite safe integer (non-integer numeric is INVALID_AMOUNT).
 *   Positive numeric cells are treated as unsigned so type determines sign; negative numeric cells carry '-'.
 */
export function parseTransactionAmount(cell: RawCell): AmountParseResult {
  if (cell.kind === 'empty' || cell.value === null || cell.value === undefined) {
    return invalidAmount('Amount is required');
  }

  if (cell.kind === 'number') {
    if (
      typeof cell.value !== 'number' ||
      !Number.isFinite(cell.value) ||
      !Number.isInteger(cell.value) ||
      !Number.isSafeInteger(cell.value)
    ) {
      return invalidAmount('Numeric amount must be a whole integer');
    }
    if (cell.value === 0) {
      return invalidAmount('Amount cannot be zero');
    }
    if (cell.value < 0) {
      return {
        ok: true,
        magnitude: BigInt(-cell.value),
        explicitSign: '-',
      };
    }
    return {
      ok: true,
      magnitude: BigInt(cell.value),
      explicitSign: null,
    };
  }

  if (cell.kind !== 'text' || typeof cell.value !== 'string') {
    return invalidAmount('Amount must be text or whole number');
  }

  const trimmed = cell.value.trim();
  if (trimmed.length === 0) {
    return invalidAmount('Amount is required');
  }

  let explicitSign: ExplicitSign = null;
  let body = trimmed;
  if (body.startsWith('+')) {
    explicitSign = '+';
    body = body.slice(1);
  } else if (body.startsWith('-')) {
    explicitSign = '-';
    body = body.slice(1);
  }

  if (!GROUPED_VND_PATTERN.test(body) && !PLAIN_DIGITS_PATTERN.test(body)) {
    return invalidAmount(
      'Amount must be plain digits or thousands grouped in threes with "." (VND, no decimals)',
    );
  }

  const digits = body.replaceAll('.', '');
  const magnitude = BigInt(digits);
  if (magnitude === 0n) {
    return invalidAmount('Amount cannot be zero');
  }

  if (explicitSign === '+' && magnitude > MAX_BIGINT) {
    return invalidAmount('Amount exceeds signed 64-bit integer range');
  }
  if (explicitSign === '-' && magnitude > MAX_NEGATIVE_MAGNITUDE) {
    return invalidAmount('Amount exceeds signed 64-bit integer range');
  }
  if (explicitSign === null && magnitude > MAX_NEGATIVE_MAGNITUDE) {
    return invalidAmount('Amount exceeds signed 64-bit integer range');
  }

  return { ok: true, magnitude, explicitSign };
}
