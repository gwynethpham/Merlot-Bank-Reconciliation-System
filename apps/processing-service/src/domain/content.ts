import type { RowFieldError } from '@bankrec/contracts';
import type { RawCell } from './types.js';

export const MAX_CONTENT_LENGTH = 2000;
const ESCAPED_FORMULA_PREFIX = /^'[=+\-@\t\r]/;

export type ContentParseResult =
  | { readonly ok: true; readonly content: string }
  | { readonly ok: false; readonly error: RowFieldError };

function invalidContent(message: string): ContentParseResult {
  return {
    ok: false,
    error: { field: 'content', code: 'INVALID_CONTENT', message },
  };
}

/**
 * Validates and normalizes content per docs/instruction.md §6.1:
 * - Trimmed, non-empty, max 2000 chars
 * - One leading "'" before '=', '+', '-', '@', tab, or carriage return is stripped on re-upload
 */
export function parseTransactionContent(cell: RawCell): ContentParseResult {
  if (cell.kind === 'empty' || cell.value === null || cell.value === undefined) {
    return invalidContent('Content is required');
  }

  let raw: string;
  if (typeof cell.value === 'string') {
    raw = cell.value;
  } else if (typeof cell.value === 'number') {
    raw = String(cell.value);
  } else if (cell.value instanceof Date) {
    raw = cell.rawText;
  } else {
    return invalidContent('Content must be text');
  }

  let normalized = raw.trim();
  if (ESCAPED_FORMULA_PREFIX.test(normalized)) {
    normalized = normalized.slice(1).trimStart();
  }

  if (normalized.length === 0) {
    return invalidContent('Content cannot be empty');
  }

  if (normalized.includes('\0')) {
    return invalidContent('Content must not contain NUL bytes');
  }

  if (normalized.length > MAX_CONTENT_LENGTH) {
    return invalidContent(`Content must not exceed ${MAX_CONTENT_LENGTH} characters`);
  }

  return { ok: true, content: normalized };
}
