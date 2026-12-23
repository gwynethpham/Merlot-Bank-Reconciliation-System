import { createWriteStream } from 'node:fs';
import { mkdtemp, open as fsOpen, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { StringDecoder } from 'node:string_decoder';
import { UnrecoverableFileError } from '../../application/errors.js';
import type { FileParser, FileParserInput } from '../../application/ports/file-parser.port.js';
import { resolveExcelSerialWallClock, type RawCell, type RawRow } from '../../domain/index.js';
import {
  DEFAULT_ZIP_BOMB_LIMITS,
  createBufferRandomAccessReader,
  detectFileTypeFromBuffer,
  inspectZipBufferLimits,
  inspectZipFileLimits,
  openFileRandomAccessReader,
  openZipEntryStream,
  partitionXlsxEntries,
  readZipEntryUtf8,
  verifyActualZipInflatedSize,
  type RandomAccessReader,
  type ZipBombLimits,
  type ZipEntryMetadata,
} from './file-type.js';

const REQUIRED_HEADERS = ['date', 'content', 'amount', 'type'] as const;

// Standard OOXML built-in date/time number format IDs (ECMA-376 §18.8.30).
const BUILTIN_DATE_NUM_FMT_IDS: ReadonlySet<number> = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47,
]);

interface HeaderIndices {
  readonly date: number;
  readonly content: number;
  readonly amount: number;
  readonly type: number;
}

interface WorksheetHeader {
  readonly rowNo: number;
  readonly indices: HeaderIndices;
}

export interface XlsxWorkbookMetadata {
  readonly date1904: boolean;
  readonly sharedStrings: readonly string[];
  readonly dateStyleIndices: ReadonlySet<number>;
  readonly sheetNamesByPath: ReadonlyMap<string, string>;
  readonly orderedSheetPaths: readonly string[];
}

export interface XlsxParserStats {
  readonly metadataLoads: number;
  readonly preflightRowsScanned: number;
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

function decodeXmlEntities(raw: string): string {
  if (!raw.includes('&') && !raw.includes('_x')) {
    return raw;
  }
  const unescaped = raw.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (match, entity: string) => {
      switch (entity) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default: {
          if (entity.startsWith('#x') || entity.startsWith('#X')) {
            const code = Number.parseInt(entity.slice(2), 16);
            return Number.isFinite(code) ? String.fromCodePoint(code) : match;
          }
          if (entity.startsWith('#')) {
            const code = Number.parseInt(entity.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : match;
          }
          return match;
        }
      }
    },
  );
  return unescaped.replace(/_x([0-9a-fA-F]{4})_/g, (_m, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

function readXmlAttr(attrs: string, name: string): string | undefined {
  const regex = new RegExp(`(?:^|\\s)(?:[A-Za-z0-9_-]+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const match = regex.exec(attrs);
  if (!match) {
    return undefined;
  }
  const value = match[1] ?? match[2] ?? '';
  return decodeXmlEntities(value);
}

function extractTextRuns(xmlFragment: string): string {
  // Strip phonetic guide runs (<rPh>...</rPh>) so only visible cell text is concatenated.
  const withoutPhonetic = xmlFragment.replace(
    /<(?:[A-Za-z0-9_-]+:)?rPh\b[\s\S]*?<\/(?:[A-Za-z0-9_-]+:)?rPh>/g,
    '',
  );
  const parts: string[] = [];
  const tRegex = /<(?:[A-Za-z0-9_-]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?t>/g;
  let match: RegExpExecArray | null;
  while ((match = tRegex.exec(withoutPhonetic)) !== null) {
    parts.push(decodeXmlEntities(match[1] ?? ''));
  }
  return parts.join('');
}

function isDateNumberFormatCode(formatCode: string): boolean {
  // Strip quoted literal text, escaped chars, and color/locale bracket tokens except elapsed [h]/[m]/[s].
  const cleaned = formatCode
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[(?!h\]|m\]|s\]|hh\]|mm\]|ss\])[^\]]*\]/gi, '');
  return /[ymdhs]/i.test(cleaned);
}

function normalizeOoxmlTarget(target: string): string {
  const trimmed = target.replace(/^\/+/, '');
  if (trimmed.startsWith('xl/')) {
    return trimmed;
  }
  return `xl/${trimmed.replace(/^\.\.\//, '')}`;
}

function parseWorkbookXmlAndRels(
  workbookXml: string | null,
  relsXml: string | null,
): {
  readonly date1904: boolean;
  readonly sheetNamesByPath: Map<string, string>;
  readonly orderedSheetPaths: string[];
} {
  const sheetNamesByPath = new Map<string, string>();
  const orderedSheetPaths: string[] = [];

  if (!workbookXml) {
    return { date1904: false, sheetNamesByPath, orderedSheetPaths };
  }

  const date1904Match =
    /<(?:[A-Za-z0-9_-]+:)?workbookPr\b[^>]*\bdate1904\s*=\s*(?:"(1|true)"|'(1|true)')/i.exec(
      workbookXml,
    );
  const date1904 = date1904Match !== null;

  const targetByRelId = new Map<string, string>();
  if (relsXml) {
    const relRegex = /<Relationship\b([^>]*)\/?\s*>/g;
    let match: RegExpExecArray | null;
    while ((match = relRegex.exec(relsXml)) !== null) {
      const attrs = match[1] ?? '';
      const id = readXmlAttr(attrs, 'Id');
      const target = readXmlAttr(attrs, 'Target');
      if (id && target) {
        targetByRelId.set(id, normalizeOoxmlTarget(target));
      }
    }
  }

  const sheetRegex = /<(?:[A-Za-z0-9_-]+:)?sheet\b([^>]*)\/?\s*>/g;
  let match: RegExpExecArray | null;
  let fallbackIndex = 1;
  while ((match = sheetRegex.exec(workbookXml)) !== null) {
    const attrs = match[1] ?? '';
    const name = readXmlAttr(attrs, 'name');
    const relId = readXmlAttr(attrs, 'id');
    const targetPath =
      (relId ? targetByRelId.get(relId) : undefined) ?? `xl/worksheets/sheet${fallbackIndex}.xml`;
    if (name && name.length > 0) {
      sheetNamesByPath.set(targetPath, name);
    }
    orderedSheetPaths.push(targetPath);
    fallbackIndex += 1;
  }

  return { date1904, sheetNamesByPath, orderedSheetPaths };
}

function parseStylesXml(stylesXml: string | null): Set<number> {
  const dateStyleIndices = new Set<number>();
  if (!stylesXml) {
    return dateStyleIndices;
  }

  const customDateNumFmts = new Set<number>();
  const numFmtRegex = /<(?:[A-Za-z0-9_-]+:)?numFmt\b([^>]*)\/?\s*>/g;
  let match: RegExpExecArray | null;
  while ((match = numFmtRegex.exec(stylesXml)) !== null) {
    const attrs = match[1] ?? '';
    const idRaw = readXmlAttr(attrs, 'numFmtId');
    const formatCode = readXmlAttr(attrs, 'formatCode');
    if (idRaw && formatCode) {
      const id = Number(idRaw);
      if (Number.isInteger(id) && isDateNumberFormatCode(formatCode)) {
        customDateNumFmts.add(id);
      }
    }
  }

  const cellXfsMatch =
    /<(?:[A-Za-z0-9_-]+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?cellXfs>/.exec(stylesXml);
  if (!cellXfsMatch || !cellXfsMatch[1]) {
    return dateStyleIndices;
  }

  const xfRegex = /<(?:[A-Za-z0-9_-]+:)?xf\b([^>]*)>/g;
  let xfIndex = 0;
  while ((match = xfRegex.exec(cellXfsMatch[1])) !== null) {
    const attrs = match[1] ?? '';
    const numFmtIdRaw = readXmlAttr(attrs, 'numFmtId');
    const numFmtId = numFmtIdRaw !== undefined ? Number(numFmtIdRaw) : NaN;
    if (BUILTIN_DATE_NUM_FMT_IDS.has(numFmtId) || customDateNumFmts.has(numFmtId)) {
      dateStyleIndices.add(xfIndex);
    }
    xfIndex += 1;
  }

  return dateStyleIndices;
}

const SI_OPEN_REGEX = /<(?:[A-Za-z0-9_-]+:)?si(?=[>\s/])/g;
const SI_CLOSE_REGEX = /<\/(?:[A-Za-z0-9_-]+:)?si>/g;
const ROW_OPEN_REGEX = /<(?:[A-Za-z0-9_-]+:)?row(?=[>\s/])/g;
const ROW_CLOSE_REGEX = /<\/(?:[A-Za-z0-9_-]+:)?row>/g;
const ISO_DATE_CELL_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(?:Z|([+-]\d{2}):?(\d{2}))?$/;

function findNextRegexMatch(
  regex: RegExp,
  text: string,
  fromIndex: number,
): { readonly index: number; readonly length: number } | null {
  regex.lastIndex = fromIndex;
  const match = regex.exec(text);
  if (!match) {
    return null;
  }
  return { index: match.index, length: match[0].length };
}

function parseOoxmlIsoDateWallClock(rawValue: string): Date {
  const trimmed = rawValue.trim();
  const match = ISO_DATE_CELL_REGEX.exec(trimmed);
  if (!match) {
    return new Date(NaN);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] !== undefined ? Number(match[4]) : 0;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  const fracMs = match[7] !== undefined ? Math.round(Number(`0.${match[7]}`) * 1000) : 0;
  // Treat OOXML ISO date cells as explicit wall-clock components (never local host TZ, R-8).
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(hour, minute, second, fracMs);
  if (d.getUTCFullYear() !== year || d.getUTCMonth() + 1 !== month || d.getUTCDate() !== day) {
    return new Date(NaN);
  }
  return d;
}

async function parseSharedStringsStreaming(
  reader: RandomAccessReader,
  entry: ZipEntryMetadata,
): Promise<string[]> {
  const strings: string[] = [];
  const stream = await openZipEntryStream(reader, entry);
  const decoder = new StringDecoder('utf8');
  let buffer = '';

  try {
    const consumeBuffer = (final: boolean): void => {
      let searchFrom = 0;
      while (true) {
        const openMatch = findNextRegexMatch(SI_OPEN_REGEX, buffer, searchFrom);
        if (!openMatch) {
          // Retain tail bytes so split namespace-prefixed tags like `<x:si` survive chunk boundaries (R-7).
          const tailStart = Math.max(searchFrom, buffer.length - 32);
          buffer = final ? '' : buffer.slice(tailStart);
          return;
        }
        const openEnd = buffer.indexOf('>', openMatch.index + openMatch.length);
        if (openEnd === -1) {
          buffer = final ? '' : buffer.slice(openMatch.index);
          return;
        }
        if (buffer[openEnd - 1] === '/') {
          strings.push('');
          searchFrom = openEnd + 1;
          continue;
        }
        const closeMatch = findNextRegexMatch(SI_CLOSE_REGEX, buffer, openEnd + 1);
        if (!closeMatch) {
          buffer = final ? '' : buffer.slice(openMatch.index);
          return;
        }
        strings.push(extractTextRuns(buffer.slice(openEnd + 1, closeMatch.index)));
        searchFrom = closeMatch.index + closeMatch.length;
      }
    };

    for await (const rawChunk of stream) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as Uint8Array);
      buffer += decoder.write(chunk);
      consumeBuffer(false);
    }

    buffer += decoder.end();
    consumeBuffer(true);
  } finally {
    if (!stream.destroyed) {
      stream.destroy();
    }
  }

  return strings;
}

/**
 * Loads workbook.xml, workbook.xml.rels, styles.xml, and sharedStrings.xml ONCE per workbook
 * instead of reparsing metadata per worksheet (docs/instruction.md §3.4, P7-05, P7-18).
 */
export async function loadWorkbookMetadataOnce(
  reader: RandomAccessReader,
  metadataEntries: readonly ZipEntryMetadata[],
): Promise<XlsxWorkbookMetadata> {
  const byName = new Map<string, ZipEntryMetadata>();
  for (const entry of metadataEntries) {
    byName.set(entry.name, entry);
  }

  const workbookEntry = byName.get('xl/workbook.xml');
  const relsEntry = byName.get('xl/_rels/workbook.xml.rels');
  const stylesEntry = byName.get('xl/styles.xml');
  const sharedStringsEntry = byName.get('xl/sharedStrings.xml');

  const workbookXml = workbookEntry ? await readZipEntryUtf8(reader, workbookEntry) : null;
  const relsXml = relsEntry ? await readZipEntryUtf8(reader, relsEntry) : null;
  const stylesXml = stylesEntry ? await readZipEntryUtf8(reader, stylesEntry) : null;
  const sharedStrings = sharedStringsEntry
    ? await parseSharedStringsStreaming(reader, sharedStringsEntry)
    : [];

  const { date1904, sheetNamesByPath, orderedSheetPaths } = parseWorkbookXmlAndRels(
    workbookXml,
    relsXml,
  );
  const dateStyleIndices = parseStylesXml(stylesXml);

  return {
    date1904,
    sharedStrings,
    dateStyleIndices,
    sheetNamesByPath,
    orderedSheetPaths,
  };
}

function columnLettersToIndex(cellRef: string): number | null {
  let col = 0;
  let sawLetter = false;
  for (let i = 0; i < cellRef.length; i += 1) {
    const code = cellRef.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      col = col * 26 + (code - 64);
      sawLetter = true;
    } else if (code >= 97 && code <= 122) {
      col = col * 26 + (code - 96);
      sawLetter = true;
    } else {
      break;
    }
  }
  return sawLetter ? col - 1 : null;
}

function emptyCell(): RawCell {
  return { kind: 'empty', value: null, rawText: '' };
}

function textOrEmptyCell(text: string): RawCell {
  if (text.trim().length === 0) {
    return { kind: 'empty', value: null, rawText: text };
  }
  return { kind: 'text', value: text, rawText: text };
}

function buildDateCellFromSerial(serial: number, rawText: string, date1904: boolean): RawCell {
  const resolved = resolveExcelSerialWallClock(serial, date1904);
  if (!resolved.ok) {
    // Preserve invalid serial as numeric cell so domain validation emits INVALID_DATE.
    return {
      kind: 'number',
      value: serial,
      rawText,
      ...(date1904 ? { date1904: true } : {}),
    };
  }
  const { year, month, day, hour, minute, second } = resolved.parts;
  const utcWallDate = new Date(0);
  utcWallDate.setUTCFullYear(year, month - 1, day);
  utcWallDate.setUTCHours(hour, minute, second, 0);
  return {
    kind: 'date',
    value: utcWallDate,
    rawText: formatDateWallClock(utcWallDate),
  };
}

function parseCellXml(attrs: string, innerXml: string, metadata: XlsxWorkbookMetadata): RawCell {
  const cellType = readXmlAttr(attrs, 't');
  const styleRaw = readXmlAttr(attrs, 's');
  const styleIdx = styleRaw !== undefined ? Number(styleRaw) : -1;

  if (cellType === 'inlineStr') {
    const isMatch = /<(?:[A-Za-z0-9_-]+:)?is\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?is>/.exec(
      innerXml,
    );
    return isMatch && isMatch[1] !== undefined
      ? textOrEmptyCell(extractTextRuns(isMatch[1]))
      : emptyCell();
  }

  const vMatch = /<(?:[A-Za-z0-9_-]+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?v>/.exec(
    innerXml,
  );
  if (!vMatch || vMatch[1] === undefined) {
    return emptyCell();
  }
  const rawValue = decodeXmlEntities(vMatch[1]);

  if (cellType === 's') {
    const idx = Number.parseInt(rawValue, 10);
    const shared = Number.isInteger(idx) ? metadata.sharedStrings[idx] : undefined;
    return shared !== undefined ? textOrEmptyCell(shared) : emptyCell();
  }

  if (cellType === 'str') {
    return textOrEmptyCell(rawValue);
  }

  if (cellType === 'b') {
    const boolStr = rawValue === '1' || rawValue.toLowerCase() === 'true' ? 'true' : 'false';
    return { kind: 'text', value: boolStr, rawText: boolStr };
  }

  if (cellType === 'e') {
    return textOrEmptyCell(rawValue);
  }

  if (cellType === 'd') {
    const parsedDate = parseOoxmlIsoDateWallClock(rawValue);
    if (Number.isNaN(parsedDate.getTime())) {
      return { kind: 'date', value: parsedDate, rawText: rawValue };
    }
    return { kind: 'date', value: parsedDate, rawText: formatDateWallClock(parsedDate) };
  }

  // Default / t="n": numeric value (could be styled date serial or raw number/serial).
  const num = Number(rawValue);
  if (!Number.isFinite(num)) {
    return textOrEmptyCell(rawValue);
  }

  if (styleIdx >= 0 && metadata.dateStyleIndices.has(styleIdx)) {
    return buildDateCellFromSerial(num, rawValue, metadata.date1904);
  }

  return {
    kind: 'number',
    value: num,
    rawText: String(num),
    ...(metadata.date1904 ? { date1904: true } : {}),
  };
}

function parseRowXmlCells(rowInnerXml: string, metadata: XlsxWorkbookMetadata): RawCell[] {
  const cells: RawCell[] = [];
  let implicitCol = 0;

  // Match both self-closing <c .../> and paired <c ...>...</c> tags cleanly.
  const cellRegex = /<(?:[A-Za-z0-9_-]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?c>)/g;
  let match: RegExpExecArray | null;
  while ((match = cellRegex.exec(rowInnerXml)) !== null) {
    const attrs = match[1] ?? '';
    const inner = match[2];
    const ref = readXmlAttr(attrs, 'r');
    const colIndex = ref ? (columnLettersToIndex(ref) ?? implicitCol) : implicitCol;
    implicitCol = colIndex + 1;

    while (cells.length < colIndex) {
      cells.push(emptyCell());
    }

    const parsed = inner === undefined ? emptyCell() : parseCellXml(attrs, inner, metadata);
    cells[colIndex] = parsed;
  }

  return cells;
}

interface ParsedWorksheetRow {
  readonly rowNo: number;
  readonly cells: readonly RawCell[];
}

async function* streamWorksheetRows(
  reader: RandomAccessReader,
  entry: ZipEntryMetadata,
  metadata: XlsxWorkbookMetadata,
): AsyncGenerator<ParsedWorksheetRow> {
  const stream = await openZipEntryStream(reader, entry);
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let lastRowNo = 0;

  try {
    const emitFromBuffer = function* (final: boolean): Generator<ParsedWorksheetRow> {
      let searchFrom = 0;
      while (true) {
        const openMatch = findNextRegexMatch(ROW_OPEN_REGEX, buffer, searchFrom);
        if (!openMatch) {
          // Retain tail bytes so split namespace-prefixed tags like `<x:row` survive chunk boundaries (R-7).
          buffer = final ? '' : buffer.slice(Math.max(searchFrom, buffer.length - 32));
          return;
        }

        const openEnd = buffer.indexOf('>', openMatch.index + openMatch.length);
        if (openEnd === -1) {
          buffer = final ? '' : buffer.slice(openMatch.index);
          return;
        }

        const selfClosing = buffer[openEnd - 1] === '/';
        const attrs = buffer.slice(
          openMatch.index + openMatch.length,
          selfClosing ? openEnd - 1 : openEnd,
        );
        const rAttr = readXmlAttr(attrs, 'r');
        const parsedRowNo = rAttr !== undefined ? Number.parseInt(rAttr, 10) : NaN;
        const rowNo =
          Number.isInteger(parsedRowNo) && parsedRowNo > 0 ? parsedRowNo : lastRowNo + 1;

        if (selfClosing) {
          lastRowNo = rowNo;
          yield { rowNo, cells: [] };
          searchFrom = openEnd + 1;
          continue;
        }

        const closeMatch = findNextRegexMatch(ROW_CLOSE_REGEX, buffer, openEnd + 1);
        if (!closeMatch) {
          buffer = final ? '' : buffer.slice(openMatch.index);
          return;
        }

        lastRowNo = rowNo;
        const rowInner = buffer.slice(openEnd + 1, closeMatch.index);
        yield { rowNo, cells: parseRowXmlCells(rowInner, metadata) };
        searchFrom = closeMatch.index + closeMatch.length;
      }
    };

    for await (const rawChunk of stream) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as Uint8Array);
      buffer += decoder.write(chunk);
      yield* emitFromBuffer(false);
    }

    buffer += decoder.end();
    yield* emitFromBuffer(true);
  } finally {
    if (!stream.destroyed) {
      stream.destroy();
    }
  }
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

async function preflightWorksheetHeader(
  reader: RandomAccessReader,
  entry: ZipEntryMetadata,
  sheetName: string,
  metadata: XlsxWorkbookMetadata,
): Promise<{ readonly header: WorksheetHeader | null; readonly rowsScanned: number }> {
  let rowsScanned = 0;
  for await (const { rowNo, cells } of streamWorksheetRows(reader, entry, metadata)) {
    rowsScanned += 1;
    if (cells.some((cell) => cell.kind !== 'empty')) {
      const indices = resolveHeaderIndices(cells);
      if (indices === null) {
        throw new UnrecoverableFileError(
          'INVALID_HEADER',
          `XLSX sheet "${sheetName}" is missing required header columns (date, content, amount, type)`,
        );
      }
      return { header: { rowNo, indices }, rowsScanned };
    }
  }
  return { header: null, rowsScanned };
}

function orderWorksheets(
  worksheetEntries: readonly ZipEntryMetadata[],
  metadata: XlsxWorkbookMetadata,
): readonly {
  readonly sheetNo: number;
  readonly sheetName: string;
  readonly entry: ZipEntryMetadata;
}[] {
  const entryByPath = new Map<string, ZipEntryMetadata>();
  for (const entry of worksheetEntries) {
    entryByPath.set(entry.name, entry);
  }

  const ordered: Array<{
    readonly sheetNo: number;
    readonly sheetName: string;
    readonly entry: ZipEntryMetadata;
  }> = [];
  const used = new Set<string>();

  for (const path of metadata.orderedSheetPaths) {
    const entry = entryByPath.get(path);
    if (!entry || used.has(path)) {
      continue;
    }
    used.add(path);
    const sheetNo = ordered.length + 1;
    ordered.push({
      sheetNo,
      sheetName: metadata.sheetNamesByPath.get(path) ?? `Sheet${sheetNo}`,
      entry,
    });
  }

  for (const entry of worksheetEntries) {
    if (used.has(entry.name)) {
      continue;
    }
    used.add(entry.name);
    const sheetNo = ordered.length + 1;
    ordered.push({
      sheetNo,
      sheetName: metadata.sheetNamesByPath.get(entry.name) ?? `Sheet${sheetNo}`,
      entry,
    });
  }

  return ordered;
}

/**
 * Streaming XLSX FileParser per docs/instruction.md §3.4 & §6.1:
 * - Verifies magic bytes and ZIP central directory + actual inflated zip-bomb limits BEFORE parsing
 * - Parses workbook.xml (1900/1904 date system + sheet names), styles.xml, and sharedStrings.xml ONCE per workbook
 * - Preflights every non-blank worksheet header (stopping on the first non-empty row) before yielding any rows
 * - Skips fully blank worksheets while preserving positional sheetNo (1..n)
 */
export class XlsxFileParser implements FileParser {
  public readonly fileType = 'xlsx' as const;
  private lastStats: XlsxParserStats = { metadataLoads: 0, preflightRowsScanned: 0 };

  constructor(private readonly zipLimits: ZipBombLimits = DEFAULT_ZIP_BOMB_LIMITS) {}

  getLastParseStats(): XlsxParserStats {
    return this.lastStats;
  }

  async *parse(input: FileParserInput): AsyncIterable<RawRow> {
    let tempDir: string | null = null;
    let openedFileHandle: { close(): Promise<void> } | null = null;
    this.lastStats = { metadataLoads: 0, preflightRowsScanned: 0 };

    try {
      let randomReader: RandomAccessReader;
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
          // and ZIP central directory + actual inflated bytes can be verified before parsing.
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

      // Enforce actual runtime decompressed size limit in O(1) RAM before parsing any XML.
      await verifyActualZipInflatedSize(randomReader, allEntries, this.zipLimits);

      const { metadataEntries, worksheetEntries } = partitionXlsxEntries(allEntries);
      if (worksheetEntries.length === 0) {
        throw new UnrecoverableFileError('INVALID_HEADER', 'XLSX workbook has no worksheets');
      }

      try {
        // Parse workbook metadata (date1904, styles, sharedStrings, sheet names) ONCE per workbook.
        const metadata = await loadWorkbookMetadataOnce(randomReader, metadataEntries);
        let preflightRowsScanned = 0;

        const orderedSheets = orderWorksheets(worksheetEntries, metadata);

        // §6.1 requires the whole file to fail on a missing header. Validate
        // every non-blank worksheet before the worker can commit its first batch.
        const worksheets: Array<{
          readonly sheetNo: number;
          readonly sheetName: string;
          readonly entry: ZipEntryMetadata;
          readonly header: WorksheetHeader;
        }> = [];
        for (const sheet of orderedSheets) {
          const result = await preflightWorksheetHeader(
            randomReader,
            sheet.entry,
            sheet.sheetName,
            metadata,
          );
          preflightRowsScanned += result.rowsScanned;
          if (result.header !== null) {
            worksheets.push({
              sheetNo: sheet.sheetNo,
              sheetName: sheet.sheetName,
              entry: sheet.entry,
              header: result.header,
            });
          }
        }

        this.lastStats = { metadataLoads: 1, preflightRowsScanned };

        if (worksheets.length === 0) {
          throw new UnrecoverableFileError(
            'INVALID_HEADER',
            'XLSX workbook has no sheets containing a valid header row',
          );
        }

        for (const { sheetNo, sheetName, entry, header } of worksheets) {
          for await (const { rowNo, cells } of streamWorksheetRows(randomReader, entry, metadata)) {
            if (rowNo <= header.rowNo) {
              continue;
            }

            if (cells.every((cell) => cell.kind === 'empty')) {
              continue;
            }

            const dateCell = cells[header.indices.date] ?? emptyCell();
            const contentCell = cells[header.indices.content] ?? emptyCell();
            const amountCell = cells[header.indices.amount] ?? emptyCell();
            const typeCell = cells[header.indices.type] ?? emptyCell();

            yield {
              sheetNo,
              sheetName,
              rowNo,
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
      } catch (err: unknown) {
        if (err instanceof UnrecoverableFileError) {
          throw err;
        }
        throw new UnrecoverableFileError('CORRUPT_FILE', 'XLSX archive could not be parsed', {
          cause: err,
        });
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
