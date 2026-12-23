import { Transform, type TransformCallback } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import type { ErrorRowDto } from '@bankrec/contracts';

export const ERROR_CSV_HEADER = 'date,content,amount,type,error_codes,error_message\n';

const FORMULA_INJECTION_PREFIX_REGEX = /^[=+\-@\t\r]/;
const VND_AMOUNT_LITERAL_REGEX = /^[+-]?(?:\d{1,3}(?:\.\d{3})+|\d+)$/;

/**
 * Escapes spreadsheet cell prefixes in raw error-report fields per docs/instruction.md §7.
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
 * VND amount literals are exported verbatim so leading +/- signs are preserved (§7).
 */
export function formatErrorRowAsCsvLine(row: ErrorRowDto): string {
  const dateRaw = guardFormulaInjection(rawFieldToString(row.rawData, 'date'));
  const contentRaw = guardFormulaInjection(rawFieldToString(row.rawData, 'content'));
  const rawAmount = rawFieldToString(row.rawData, 'amount');
  const amountRaw = VND_AMOUNT_LITERAL_REGEX.test(rawAmount)
    ? rawAmount
    : guardFormulaInjection(rawAmount);
  const typeRaw = guardFormulaInjection(rawFieldToString(row.rawData, 'type'));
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
 * with memory bounded by one incomplete input record and stream buffers.
 */
export class NdjsonToCsvReportTransform extends Transform {
  private readonly decoder = new StringDecoder('utf8');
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

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    try {
      this.emitHeaderIfNeeded();
      const text = this.remainder + this.decoder.write(chunk);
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
      const trimmed = (this.remainder + this.decoder.end()).trim();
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
