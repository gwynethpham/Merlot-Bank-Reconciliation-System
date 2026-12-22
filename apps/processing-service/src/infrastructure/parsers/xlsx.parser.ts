import { createWriteStream } from 'node:fs';
import { mkdtemp, open as fsOpen, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import ExcelJS from 'exceljs';
import { UnrecoverableFileError } from '../../application/errors.js';
import type { FileParser, FileParserInput } from '../../application/ports/file-parser.port.js';
import type { RawCell, RawRow } from '../../domain/index.js';
import {
  DEFAULT_ZIP_BOMB_LIMITS,
  createBufferRandomAccessReader,
  detectFileTypeFromBuffer,
  inspectZipBufferLimits,
  inspectZipFileLimits,
  openFileRandomAccessReader,
  partitionXlsxEntries,
  streamCanonicalZipEntries,
  verifyActualZipInflatedSize,
  type ZipBombLimits,
  type ZipEntryMetadata,
} from './file-type.js';

const REQUIRED_HEADERS = ['date', 'content', 'amount', 'type'] as const;

interface HeaderIndices {
  readonly date: number;
  readonly content: number;
  readonly amount: number;
  readonly type: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

function formatDateWallClock(d: Date): string {
  const rounded = new Date(Math.round(d.getTime() / 1000) * 1000);
  return `${pad2(rounded.getUTCDate())}/${pad2(rounded.getUTCMonth() + 1)}/${pad4(rounded.getUTCFullYear())} ${pad2(rounded.getUTCHours())}:${pad2(rounded.getUTCMinutes())}:${pad2(rounded.getUTCSeconds())}`;
}

function extractRawCell(value: ExcelJS.CellValue): RawCell {
  if (value === null || value === undefined) {
    return { kind: 'empty', value: null, rawText: '' };
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      return { kind: 'date', value, rawText: '' };
    }
    return { kind: 'date', value, rawText: formatDateWallClock(value) };
  }

  if (typeof value === 'number') {
    return { kind: 'number', value, rawText: String(value) };
  }

  if (typeof value === 'string') {
    if (value.trim().length === 0) {
      return { kind: 'empty', value: null, rawText: value };
    }
    return { kind: 'text', value, rawText: value };
  }

  if (typeof value === 'boolean') {
    const str = String(value);
    return { kind: 'text', value: str, rawText: str };
  }

  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      const text = value.richText.map((part) => part.text).join('');
      if (text.trim().length === 0) {
        return { kind: 'empty', value: null, rawText: text };
      }
      return { kind: 'text', value: text, rawText: text };
    }
    if ('text' in value && typeof value.text === 'string') {
      const text = value.text;
      if (text.trim().length === 0) {
        return { kind: 'empty', value: null, rawText: text };
      }
      return { kind: 'text', value: text, rawText: text };
    }
    if ('result' in value) {
      const result = (value as { result?: ExcelJS.CellValue }).result;
      return extractRawCell(result ?? null);
    }
    if ('error' in value) {
      const errText = String((value as { error: unknown }).error);
      return { kind: 'text', value: errText, rawText: errText };
    }
  }

  return { kind: 'empty', value: null, rawText: '' };
}

function rowValuesToCells(row: ExcelJS.Row): RawCell[] {
  const cells: RawCell[] = [];
  const count = row.cellCount;
  for (let col = 1; col <= count; col += 1) {
    cells.push(extractRawCell(row.getCell(col).value));
  }
  return cells;
}

function resolveHeaderIndices(cells: readonly RawCell[]): HeaderIndices | null {
  const indexByName = new Map<string, number>();
  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i];
    if (!cell || cell.kind === 'empty') {
      continue;
    }
    const normalized = cell.rawText.trim().toLowerCase();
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
    date: indexByName.get('date')!,
    content: indexByName.get('content')!,
    amount: indexByName.get('amount')!,
    type: indexByName.get('type')!,
  };
}

function emptyCell(): RawCell {
  return { kind: 'empty', value: null, rawText: '' };
}

async function readLeadingBytes(filePath: string, maxBytes = 64): Promise<Buffer> {
  const handle = await fsOpen(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Streaming XLSX FileParser per docs/instruction.md §3.4 & §6.1:
 * - Verifies magic bytes and ZIP central directory zip-bomb limits BEFORE decompression
 * - Iterates all sheets (sheetNo 1..n, rowNo restarts per sheet)
 * - Preserves cell type (text, number, date) for domain validation
 */
export class XlsxFileParser implements FileParser {
  public readonly fileType = 'xlsx' as const;

  constructor(private readonly zipLimits: ZipBombLimits = DEFAULT_ZIP_BOMB_LIMITS) {}

  async *parse(input: FileParserInput): AsyncIterable<RawRow> {
    let tempDir: string | null = null;
    let openedFileHandle: { close(): Promise<void> } | null = null;

    try {
      let randomReader: ReturnType<typeof createBufferRandomAccessReader>;
      let allEntries: readonly ZipEntryMetadata[];

      if (input.kind === 'buffer') {
        const detected = detectFileTypeFromBuffer(input.buffer);
        if (detected !== 'xlsx') {
          throw new UnrecoverableFileError(
            'UNSUPPORTED_FILE_TYPE',
            'Expected .xlsx archive based on magic bytes',
          );
        }
        const inspection = await inspectZipBufferLimits(input.buffer, this.zipLimits);
        randomReader = createBufferRandomAccessReader(input.buffer);
        allEntries = inspection.entries;
      } else {
        let targetPath: string;
        if (input.kind === 'file') {
          targetPath = input.filePath;
        } else {
          // Spill stream to temp file with a compressed-size cap so heap and tmpdir stay bounded
          // and ZIP central directory + actual inflated bytes can be verified before ExcelJS runs.
          tempDir = await mkdtemp(join(tmpdir(), 'bankrec-xlsx-'));
          targetPath = join(tempDir, 'source.xlsx');
          const maxCompressedBytes =
            this.zipLimits.maxCompressedBytes ?? this.zipLimits.maxUncompressedBytes;
          let writtenBytes = 0;
          const sizeGuard = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              writtenBytes += chunk.length;
              if (writtenBytes > maxCompressedBytes) {
                callback(
                  new UnrecoverableFileError(
                    'ZIP_BOMB_DETECTED',
                    `XLSX compressed stream size exceeds limit (${maxCompressedBytes} bytes)`,
                  ),
                );
                return;
              }
              callback(null, chunk);
            },
          });
          await pipeline(input.stream, sizeGuard, createWriteStream(targetPath));
        }

        const head = await readLeadingBytes(targetPath);
        const detected = detectFileTypeFromBuffer(head);
        if (detected !== 'xlsx') {
          throw new UnrecoverableFileError(
            'UNSUPPORTED_FILE_TYPE',
            'Expected .xlsx archive based on magic bytes',
          );
        }
        const inspection = await inspectZipFileLimits(targetPath, this.zipLimits);
        const fileReader = await openFileRandomAccessReader(targetPath);
        openedFileHandle = fileReader;
        randomReader = fileReader.reader;
        allEntries = inspection.entries;
      }

      // Enforce actual runtime decompressed size limit in O(1) RAM before ExcelJS parses anything.
      await verifyActualZipInflatedSize(randomReader, allEntries, this.zipLimits);

      const { metadataEntries, worksheetEntries } = partitionXlsxEntries(allEntries);
      if (worksheetEntries.length === 0) {
        throw new UnrecoverableFileError('INVALID_HEADER', 'XLSX workbook has no worksheets');
      }

      let sheetNo = 0;
      let validSheetHeaderCount = 0;

      try {
        for (const wsEntry of worksheetEntries) {
          // Feed one worksheet per WorkbookReader so async backpressure during DB batch writes
          // cannot cause ExcelJS/unzipper to drop subsequent worksheet entries.
          const sheetStream = Readable.from(
            streamCanonicalZipEntries(randomReader, [...metadataEntries, wsEntry]),
          );
          try {
            const workbookReader = new ExcelJS.stream.xlsx.WorkbookReader(sheetStream, {
              sharedStrings: 'cache',
              hyperlinks: 'ignore',
              styles: 'cache',
              worksheets: 'emit',
            });

            for await (const worksheetReader of workbookReader) {
              sheetNo += 1;
              const rawName = Reflect.get(worksheetReader, 'name');
              const sheetName =
                typeof rawName === 'string' && rawName.length > 0 ? rawName : `Sheet${sheetNo}`;

              let header: HeaderIndices | null = null;

              for await (const row of worksheetReader) {
                const cells = rowValuesToCells(row);
                const hasContent = cells.some((c) => c.kind !== 'empty');
                if (!hasContent) {
                  continue;
                }

                if (header === null) {
                  header = resolveHeaderIndices(cells);
                  if (header === null) {
                    throw new UnrecoverableFileError(
                      'INVALID_HEADER',
                      `XLSX sheet "${sheetName}" is missing required header columns (date, content, amount, type)`,
                    );
                  }
                  validSheetHeaderCount += 1;
                  continue;
                }

                const dateCell = cells[header.date] ?? emptyCell();
                const contentCell = cells[header.content] ?? emptyCell();
                const amountCell = cells[header.amount] ?? emptyCell();
                const typeCell = cells[header.type] ?? emptyCell();

                yield {
                  sheetNo,
                  sheetName,
                  rowNo: row.number,
                  cells: {
                    date: dateCell,
                    content: contentCell,
                    amount: amountCell,
                    type: typeCell,
                  },
                  rawData: {
                    date: dateCell.rawText,
                    content: contentCell.rawText,
                    amount: amountCell.rawText,
                    type: typeCell.rawText,
                  },
                };
              }
            }
          } finally {
            if (!sheetStream.destroyed) {
              sheetStream.destroy();
            }
          }
        }
      } catch (err: unknown) {
        if (err instanceof UnrecoverableFileError) {
          throw err;
        }
        throw new UnrecoverableFileError('CORRUPT_FILE', 'XLSX archive could not be parsed', {
          cause: err,
        });
      }

      if (validSheetHeaderCount === 0) {
        throw new UnrecoverableFileError(
          'INVALID_HEADER',
          'XLSX workbook has no sheets containing a valid header row',
        );
      }
    } finally {
      if (openedFileHandle !== null) {
        await openedFileHandle.close().catch(() => undefined);
      }
      if (tempDir !== null) {
        await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }
}
