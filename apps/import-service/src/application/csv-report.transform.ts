import { Transform, type TransformCallback } from 'node:stream';
import type { ErrorRowDto } from '@bankrec/contracts';

export const ERROR_CSV_HEADER = 'date,content,amount,type,error_codes,error_message\n';

const FORMULA_INJECTION_PREFIX_REGEX = /^[=+\-@]/;

/**
 * Guards spreadsheet formula injection on exported `content` cells per docs/instruction.md §7.
 * Cells starting with =, +, -, or @ are prefixed with a single leading `'`.
 * (The importer strips that single `'` back on re-upload per §6.1.)
 */
export function guardFormulaInjection(value: string): string {
  if (FORMULA_INJECTION_PREFIX_REGEX.test(value)) {
    return `'${value}`;
  }
  return value;
}

/**
 * RFC 4180 CSV field serializer.
 */
export function escapeCsvField(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n') || value.includes('\r')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function rawFieldToString(rawData: Record<string, unknown>, key: string): string {
  const value = rawData[key];
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

/**
 * Formats one ErrorRowDto into a CSV line (without trailing newline).
 * Keeps the 4 original columns first (`date`, `content`, `amount`, `type`) followed by
 * `error_codes` and `error_message` so the CSV can be fixed and re-uploaded directly.
 * `amount` is exported verbatim as raw text so leading +/- signs are preserved (§7).
 */
export function formatErrorRowAsCsvLine(row: ErrorRowDto): string {
  const dateRaw = rawFieldToString(row.rawData, 'date');
  const contentRaw = guardFormulaInjection(rawFieldToString(row.rawData, 'content'));
  const amountRaw = rawFieldToString(row.rawData, 'amount');
  const typeRaw = rawFieldToString(row.rawData, 'type');
  const errorCodes = row.errors.map((e) => e.code).join(';');
  const errorMessage = row.errors.map((e) => `${e.field}: ${e.message}`).join('; ');

  return [
    escapeCsvField(dateRaw),
    escapeCsvField(contentRaw),
    escapeCsvField(amountRaw),
    escapeCsvField(typeRaw),
    escapeCsvField(errorCodes),
    escapeCsvField(errorMessage),
  ].join(',');
}

/**
 * Streaming Transform that accepts raw UTF-8 NDJSON chunks of `ErrorRowDto` objects
 * and emits a UTF-8 CSV stream (header first, then one CSV line per error row)
 * with O(1) memory overhead.
 */
export class NdjsonToCsvReportTransform extends Transform {
  private headerEmitted = false;
  private remainder = '';

  constructor() {
    super();
  }

  private emitHeaderIfNeeded(): void {
    if (!this.headerEmitted) {
      this.headerEmitted = true;
      this.push(ERROR_CSV_HEADER, 'utf8');
    }
  }

  override _transform(
    chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: TransformCallback,
  ): void {
    try {
      this.emitHeaderIfNeeded();
      const text = this.remainder + (typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      const lines = text.split('\n');
      this.remainder = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.length === 0) {
          continue;
        }
        const parsed = JSON.parse(trimmed) as ErrorRowDto;
        this.push(`${formatErrorRowAsCsvLine(parsed)}\n`, 'utf8');
      }
      callback();
    } catch (err: unknown) {
      callback(err instanceof Error ? err : new Error('Failed to transform NDJSON error row'));
    }
  }

  override _flush(callback: TransformCallback): void {
    try {
      this.emitHeaderIfNeeded();
      const trimmed = this.remainder.trim();
      this.remainder = '';
      if (trimmed.length > 0) {
        const parsed = JSON.parse(trimmed) as ErrorRowDto;
        this.push(`${formatErrorRowAsCsvLine(parsed)}\n`, 'utf8');
      }
      callback();
    } catch (err: unknown) {
      callback(err instanceof Error ? err : new Error('Failed to flush NDJSON error report'));
    }
  }
}
