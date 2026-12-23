import { createWriteStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

export type SampleFormat = 'csv' | 'xlsx';

export interface GenerateSampleOptions {
  readonly rows: number;
  readonly format: SampleFormat;
  readonly errorRate: number;
  readonly outPath: string;
  readonly sheets: number;
  readonly useSharedStrings: boolean;
}

export interface GenerateSampleResult {
  readonly format: SampleFormat;
  readonly rows: number;
  readonly validRows: number;
  readonly invalidRows: number;
  readonly sheets: number;
  readonly useSharedStrings: boolean;
  readonly outPath: string;
  readonly bytes: number;
  readonly durationMs: number;
}

const EXCEL_MAX_DATA_ROWS_PER_SHEET = 1_048_575;
const CSV_FLUSH_THRESHOLD_BYTES = 64 * 1024;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatVndGrouped(absAmount: number): string {
  const digits = String(absAmount);
  const parts: string[] = [];
  for (let i = digits.length; i > 0; i -= 3) {
    parts.push(digits.slice(Math.max(0, i - 3), i));
  }
  return parts.reverse().join('.');
}

function buildRow(
  index: number,
  isError: boolean,
): readonly [date: string, content: string, amount: string, type: string] {
  const day = (index % 28) + 1;
  const month = ((index >> 4) % 12) + 1;
  const hour = index % 24;
  const minute = (index * 7) % 60;
  const second = (index * 13) % 60;
  const dateStr = `${pad2(day)}/${pad2(month)}/2025 ${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;

  if (isError) {
    const kind = index % 5;
    if (kind === 0) {
      return ['31/02/2025 10:20:11', `=SUM(A1:A2) row ${index}`, '+100.000', 'Deposit'];
    }
    if (kind === 1) {
      return [dateStr, `Sign mismatch row ${index}`, '+250.000', 'Withdraw'];
    }
    if (kind === 2) {
      return [dateStr, `Zero amount row ${index}`, '0', 'Deposit'];
    }
    if (kind === 3) {
      return [dateStr, `Bad type row ${index}`, '-50.000', 'Transfer'];
    }
    return [dateStr, '', '+75.000', 'Deposit'];
  }

  const isDeposit = index % 2 === 0;
  const amountValue = ((index % 500) + 1) * 10_000;
  const grouped = formatVndGrouped(amountValue);
  const amountStr = index % 10 === 0 ? grouped : isDeposit ? `+${grouped}` : `-${grouped}`;
  const typeStr = isDeposit ? 'Deposit' : 'Withdraw';
  return [dateStr, `Bank transaction ref ${index}`, amountStr, typeStr];
}

function shouldInjectError(index: number, errorRate: number): boolean {
  if (errorRate <= 0) {
    return false;
  }
  if (errorRate >= 1) {
    return true;
  }
  // Deterministic accumulator spread uniformly across rows
  const prevBucket = Math.floor(index * errorRate);
  const nextBucket = Math.floor((index + 1) * errorRate);
  return nextBucket > prevBucket;
}

function csvEscape(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n') || value.includes('\r')) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

async function writeChunk(stream: NodeJS.WritableStream, chunk: string): Promise<void> {
  if (!stream.write(chunk, 'utf8')) {
    await new Promise<void>((resolve, reject) => {
      const onDrain = (): void => {
        cleanup();
        resolve();
      };
      const onError = (err: Error): void => {
        cleanup();
        reject(err);
      };
      const cleanup = (): void => {
        stream.off('drain', onDrain);
        stream.off('error', onError);
      };
      stream.once('drain', onDrain);
      stream.once('error', onError);
    });
  }
}

async function generateCsv(opts: GenerateSampleOptions): Promise<{
  validRows: number;
  invalidRows: number;
}> {
  const ws = createWriteStream(opts.outPath, { encoding: 'utf8' });
  let validRows = 0;
  let invalidRows = 0;
  let buffer = 'date,content,amount,type\n';

  try {
    for (let i = 0; i < opts.rows; i += 1) {
      const isErr = shouldInjectError(i, opts.errorRate);
      if (isErr) {
        invalidRows += 1;
      } else {
        validRows += 1;
      }
      const [date, content, amount, type] = buildRow(i, isErr);
      buffer += `${date},${csvEscape(content)},${amount},${type}\n`;
      if (buffer.length >= CSV_FLUSH_THRESHOLD_BYTES) {
        await writeChunk(ws, buffer);
        buffer = '';
      }
    }
    if (buffer.length > 0) {
      await writeChunk(ws, buffer);
    }
    await new Promise<void>((resolve, reject) => {
      ws.once('finish', resolve);
      ws.once('error', reject);
      ws.end();
    });
  } catch (err: unknown) {
    ws.destroy();
    throw err;
  }

  return { validRows, invalidRows };
}

async function generateXlsx(opts: GenerateSampleOptions): Promise<{
  validRows: number;
  invalidRows: number;
  sheets: number;
}> {
  const minSheets = Math.max(1, Math.ceil(opts.rows / EXCEL_MAX_DATA_ROWS_PER_SHEET));
  const sheetCount = Math.max(opts.sheets, minSheets);
  const rowsPerSheet = Math.ceil(opts.rows / sheetCount);

  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    filename: opts.outPath,
    useSharedStrings: opts.useSharedStrings,
    useStyles: false,
  });

  let validRows = 0;
  let invalidRows = 0;
  let globalIdx = 0;

  for (let s = 1; s <= sheetCount && globalIdx < opts.rows; s += 1) {
    const sheet = workbook.addWorksheet(`Sheet${s}`);
    sheet.addRow(['date', 'content', 'amount', 'type']).commit();

    const endIdx = Math.min(opts.rows, globalIdx + rowsPerSheet);
    for (; globalIdx < endIdx; globalIdx += 1) {
      const isErr = shouldInjectError(globalIdx, opts.errorRate);
      if (isErr) {
        invalidRows += 1;
      } else {
        validRows += 1;
      }
      const [date, content, amount, type] = buildRow(globalIdx, isErr);
      sheet.addRow([date, content, amount, type]).commit();
    }
    sheet.commit();
  }

  await workbook.commit();
  return { validRows, invalidRows, sheets: sheetCount };
}

export async function generateSampleFile(
  opts: GenerateSampleOptions,
): Promise<GenerateSampleResult> {
  if (!Number.isInteger(opts.rows) || opts.rows <= 0) {
    throw new Error(`--rows must be a positive integer, got ${opts.rows}`);
  }
  if (!Number.isFinite(opts.errorRate) || opts.errorRate < 0 || opts.errorRate > 1) {
    throw new Error(`--error-rate must be between 0 and 1, got ${opts.errorRate}`);
  }
  if (!Number.isInteger(opts.sheets) || opts.sheets <= 0) {
    throw new Error(`--sheets must be a positive integer, got ${opts.sheets}`);
  }

  await mkdir(path.dirname(path.resolve(opts.outPath)), { recursive: true });
  const startedAt = Date.now();

  let validRows: number;
  let invalidRows: number;
  let sheets = 1;

  if (opts.format === 'csv') {
    const res = await generateCsv(opts);
    validRows = res.validRows;
    invalidRows = res.invalidRows;
  } else {
    const res = await generateXlsx(opts);
    validRows = res.validRows;
    invalidRows = res.invalidRows;
    sheets = res.sheets;
  }

  const info = await stat(opts.outPath);
  return {
    format: opts.format,
    rows: opts.rows,
    validRows,
    invalidRows,
    sheets,
    useSharedStrings: opts.useSharedStrings,
    outPath: opts.outPath,
    bytes: info.size,
    durationMs: Date.now() - startedAt,
  };
}

export function parseCliArgs(argv: readonly string[]): GenerateSampleOptions {
  let rows = 1_000_000;
  let format: SampleFormat = 'csv';
  let errorRate = 0.01;
  let outPath: string | undefined;
  let sheets: number | undefined;
  let useSharedStrings = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      continue;
    }
    const next = argv[i + 1];
    if (arg === '--rows' && next !== undefined) {
      rows = Number(next);
      i += 1;
    } else if (arg === '--format' && next !== undefined) {
      if (next !== 'csv' && next !== 'xlsx') {
        throw new Error(`Unsupported --format '${next}'; expected csv or xlsx`);
      }
      format = next;
      i += 1;
    } else if (arg === '--error-rate' && next !== undefined) {
      errorRate = Number(next);
      i += 1;
    } else if (arg === '--out' && next !== undefined) {
      outPath = next;
      i += 1;
    } else if (arg === '--sheets' && next !== undefined) {
      sheets = Number(next);
      i += 1;
    } else if (arg === '--shared-strings') {
      useSharedStrings = true;
    } else if (arg === '--help' || arg === '-h') {
      process.stdout.write(
        'Usage: tsx scripts/generate-sample.ts [--rows 1000000] [--format csv|xlsx] [--error-rate 0.01] [--out samples/out.csv] [--sheets 2] [--shared-strings]\n',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }

  const resolvedSheets =
    sheets ?? (format === 'xlsx' && rows > 500_000 ? Math.ceil(rows / 500_000) : 1);
  const resolvedOut = outPath ?? path.join('samples', `transactions-${rows}.${format}`);

  return {
    rows,
    format,
    errorRate,
    outPath: resolvedOut,
    sheets: resolvedSheets,
    useSharedStrings,
  };
}

function isDirectExecution(): boolean {
  const currentFile = fileURLToPath(import.meta.url);
  const invokedFile = process.argv[1] ? path.resolve(process.argv[1]) : '';
  return invokedFile === currentFile;
}

if (isDirectExecution()) {
  const opts = parseCliArgs(process.argv.slice(2));
  generateSampleFile(opts)
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`${JSON.stringify({ level: 'error', message })}\n`);
      process.exit(1);
    });
}
