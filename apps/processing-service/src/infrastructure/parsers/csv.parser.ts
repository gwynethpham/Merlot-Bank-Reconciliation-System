import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { CsvError, parse } from 'csv-parse';
import { UnrecoverableFileError } from '../../application/errors.js';
import type { FileParser, FileParserInput } from '../../application/ports/file-parser.port.js';
import type { RawCell, RawRow } from '../../domain/index.js';

const REQUIRED_HEADERS = ['date', 'content', 'amount', 'type'] as const;
type RequiredHeader = (typeof REQUIRED_HEADERS)[number];

interface CsvRecordWithInfo {
  readonly record: string[];
  readonly info: {
    readonly lines: number;
  };
}

interface HeaderIndices {
  readonly date: number;
  readonly content: number;
  readonly amount: number;
  readonly type: number;
}

function toTextCell(raw: string | undefined): RawCell {
  const text = raw ?? '';
  if (text.trim().length === 0) {
    return { kind: 'empty', value: null, rawText: text };
  }
  return { kind: 'text', value: text, rawText: text };
}

function resolveHeaderIndices(record: readonly string[]): HeaderIndices | null {
  const indexByName = new Map<string, number>();
  for (let i = 0; i < record.length; i += 1) {
    const normalized = (record[i] ?? '').trim().toLowerCase();
    if (normalized.length > 0 && !indexByName.has(normalized)) {
      indexByName.set(normalized, i);
    }
  }

  for (const required of REQUIRED_HEADERS) {
    if (!indexByName.has(required)) {
      return null;
    }
  }

  return {
    date: indexByName.get('date' satisfies RequiredHeader)!,
    content: indexByName.get('content' satisfies RequiredHeader)!,
    amount: indexByName.get('amount' satisfies RequiredHeader)!,
    type: indexByName.get('type' satisfies RequiredHeader)!,
  };
}

function isCompletelyEmptyRow(record: readonly string[]): boolean {
  return record.every((cell) => cell.trim().length === 0);
}

function toReadableStream(input: FileParserInput): Readable {
  switch (input.kind) {
    case 'stream':
      return input.stream;
    case 'file':
      return createReadStream(input.filePath);
    case 'buffer':
      return Readable.from([input.buffer]);
  }
}

function isCsvSyntaxError(err: unknown): boolean {
  if (err instanceof CsvError) {
    return true;
  }
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' && code.startsWith('CSV_');
  }
  return false;
}

export const DEFAULT_CSV_MAX_RECORD_BYTES = 1024 * 1024; // 1 MiB per CSV record (P7-15)

export interface CsvFileParserOptions {
  readonly maxRecordBytes?: number;
}

/**
 * Streaming CSV FileParser per docs/instruction.md §3.4 & §6.1:
 * - UTF-8 with BOM stripped
 * - Case-insensitive trimmed headers (extra columns ignored)
 * - Empty rows skipped while preserving physical file line numbers as rowNo
 * - Enforces per-record byte cap (max_record_size) to bound parser memory (P7-15)
 * - Missing required header throws UnrecoverableFileError('INVALID_HEADER')
 * - Source I/O errors (e.g. S3 ECONNRESET) propagate as transient errors for retry
 */
export class CsvFileParser implements FileParser {
  public readonly fileType = 'csv' as const;
  private readonly maxRecordBytes: number;

  constructor(options?: CsvFileParserOptions) {
    this.maxRecordBytes = options?.maxRecordBytes ?? DEFAULT_CSV_MAX_RECORD_BYTES;
  }

  async *parse(input: FileParserInput): AsyncIterable<RawRow> {
    const source = toReadableStream(input);
    const parser = parse({
      bom: true,
      info: true,
      relax_column_count: true,
      skip_empty_lines: false,
      max_record_size: this.maxRecordBytes,
    });

    let sourceError: Error | null = null;
    source.on('error', (err: Error) => {
      sourceError = err;
      parser.destroy(err);
    });
    source.pipe(parser);

    let header: HeaderIndices | null = null;

    try {
      for await (const chunk of parser as AsyncIterable<CsvRecordWithInfo>) {
        const record = chunk.record;
        if (isCompletelyEmptyRow(record)) {
          continue;
        }

        if (header === null) {
          header = resolveHeaderIndices(record);
          if (header === null) {
            throw new UnrecoverableFileError(
              'INVALID_HEADER',
              'CSV header row must contain date, content, amount, and type columns',
            );
          }
          continue;
        }

        const dateRaw = record[header.date] ?? '';
        const contentRaw = record[header.content] ?? '';
        const amountRaw = record[header.amount] ?? '';
        const typeRaw = record[header.type] ?? '';

        yield {
          sheetNo: 1,
          sheetName: null,
          rowNo: chunk.info.lines,
          cells: {
            date: toTextCell(dateRaw),
            content: toTextCell(contentRaw),
            amount: toTextCell(amountRaw),
            type: toTextCell(typeRaw),
          },
          rawData: {
            date: dateRaw,
            content: contentRaw,
            amount: amountRaw,
            type: typeRaw,
          },
        };
      }
    } catch (err: unknown) {
      if (err instanceof UnrecoverableFileError) {
        throw err;
      }
      if (sourceError !== null && err === sourceError) {
        throw err;
      }
      if (isCsvSyntaxError(err)) {
        throw new UnrecoverableFileError('CORRUPT_FILE', 'CSV stream could not be parsed', {
          cause: err,
        });
      }
      throw err;
    } finally {
      source.destroy();
      parser.destroy();
    }

    if (header === null) {
      throw new UnrecoverableFileError(
        'INVALID_HEADER',
        'CSV file is empty or missing required header row',
      );
    }
  }
}
