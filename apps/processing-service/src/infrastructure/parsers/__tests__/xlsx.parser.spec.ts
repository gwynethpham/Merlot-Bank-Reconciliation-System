import { Readable } from 'node:stream';
import { deflateRawSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import { UnrecoverableFileError } from '../../../application/errors.js';
import { validateRow, type RawRow } from '../../../domain/index.js';
import { detectFileTypeFromBuffer, inspectZipBufferLimits } from '../file-type.js';
import { XlsxFileParser } from '../xlsx.parser.js';

async function buildTwoSheetXlsx(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();

  const sheet1 = wb.addWorksheet('January');
  sheet1.addRow(['Date', 'Content', 'Amount', 'Type']);
  sheet1.addRow([
    new Date(Date.UTC(2020, 2, 21, 10, 20, 11)),
    'Numeric withdraw',
    100000,
    'Withdraw',
  ]);
  sheet1.addRow(['21/03/2020 11:00:00', 'Text deposit', '+250.000', 'Deposit']);

  const sheet2 = wb.addWorksheet('February');
  sheet2.addRow(['date', 'content', 'amount', 'type', 'extra_col']);
  sheet2.addRow(['22/03/2020 09:15:00', 'Sheet2 row', 50000, 'Deposit', 'ignored']);

  const arr = await wb.xlsx.writeBuffer();
  return Buffer.from(arr);
}

/**
 * Constructs a synthetic ZIP archive supporting both stored (method 0) and DEFLATE (method 8)
 * entries, optionally spoofing declaredUncompressedSize independently of real payload size.
 */
function buildSyntheticZip(
  entries: Array<{
    name: string;
    declaredUncompressedSize: number;
    rawPayload?: Buffer;
    deflate?: boolean;
  }>,
): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const method = entry.deflate ? 8 : 0;
    const payload = entry.rawPayload
      ? entry.deflate
        ? deflateRawSync(entry.rawPayload)
        : entry.rawPayload
      : Buffer.alloc(0);

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(entry.declaredUncompressedSize, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(localHeader, 30);
    localParts.push(localHeader, payload);

    const cdEntry = Buffer.alloc(46 + nameBuf.length);
    cdEntry.writeUInt32LE(0x02014b50, 0);
    cdEntry.writeUInt16LE(20, 4);
    cdEntry.writeUInt16LE(20, 6);
    cdEntry.writeUInt16LE(method, 10);
    cdEntry.writeUInt32LE(payload.length, 20);
    cdEntry.writeUInt32LE(entry.declaredUncompressedSize, 24);
    cdEntry.writeUInt16LE(nameBuf.length, 28);
    cdEntry.writeUInt32LE(offset, 42);
    nameBuf.copy(cdEntry, 46);
    cdParts.push(cdEntry);

    offset += localHeader.length + payload.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe('P2-03 XLSX Streaming Parser, Magic Bytes & Zip-Bomb Guard', () => {
  it('AC-7: reads every sheet with restarted rowNo and preserves date/number/text cell types', async () => {
    const buffer = await buildTwoSheetXlsx();
    const parser = new XlsxFileParser();
    const rows: RawRow[] = [];

    for await (const row of parser.parse({ kind: 'buffer', buffer })) {
      rows.push(row);
    }

    expect(rows).toHaveLength(3);

    expect(rows[0]?.sheetNo).toBe(1);
    expect(rows[0]?.sheetName).toBe('January');
    expect(rows[0]?.rowNo).toBe(2);
    expect(rows[0]?.cells.date.kind).toBe('date');
    expect(rows[0]?.cells.amount.kind).toBe('number');

    const validated0 = validateRow(rows[0]!);
    expect(validated0.ok).toBe(true);
    if (validated0.ok) {
      expect(validated0.transaction.occurredAt.toISOString()).toBe('2020-03-21T03:20:11.000Z');
      expect(validated0.transaction.amount).toBe(-100000n);
      expect(validated0.transaction.type).toBe('WITHDRAW');
    }

    expect(rows[1]?.sheetNo).toBe(1);
    expect(rows[1]?.rowNo).toBe(3);
    expect(rows[1]?.cells.amount.kind).toBe('text');

    expect(rows[2]?.sheetNo).toBe(2);
    expect(rows[2]?.sheetName).toBe('February');
    expect(rows[2]?.rowNo).toBe(2);
    expect(rows[2]?.cells.amount.kind).toBe('number');
  });

  it('AC-4: rejects an XLSX with a missing later header before yielding rows', async () => {
    const workbook = new ExcelJS.Workbook();
    const validSheet = workbook.addWorksheet('Transactions');
    validSheet.addRow(['date', 'content', 'amount', 'type']);
    validSheet.addRow(['21/03/2020 10:20:11', 'Deposit', 100000, 'Deposit']);
    workbook.addWorksheet('Missing type').addRow(['date', 'content', 'amount']);

    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const rows = new XlsxFileParser().parse({ kind: 'buffer', buffer })[Symbol.asyncIterator]();

    try {
      await expect(rows.next()).rejects.toMatchObject({ code: 'INVALID_HEADER' });
    } finally {
      await rows.return?.();
    }
  });

  it('AC-4: skips blank and header-only XLSX sheets without renumbering other sheets', async () => {
    const workbook = new ExcelJS.Workbook();
    const firstSheet = workbook.addWorksheet('January');
    firstSheet.addRow(['date', 'content', 'amount', 'type']);
    firstSheet.addRow(['21/03/2020 10:20:11', 'January deposit', 100000, 'Deposit']);
    workbook.addWorksheet('Blank');
    workbook.addWorksheet('Header only').addRow(['date', 'content', 'amount', 'type']);
    const lastDataSheet = workbook.addWorksheet('April');
    lastDataSheet.addRow([' ', '', ' ', '']);
    lastDataSheet.addRow([' Type ', 'amount', 'CONTENT', 'date', 'extra']);
    lastDataSheet.addRow(['Withdraw', 50000, 'April withdrawal', '21/03/2020 10:20:11']);
    workbook.addWorksheet('Last blank');

    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const rows: RawRow[] = [];
    for await (const row of new XlsxFileParser().parse({
      kind: 'stream',
      stream: Readable.from([buffer]),
    })) {
      rows.push(row);
    }

    expect(rows.map((row) => [row.sheetNo, row.rowNo, row.rawData.content])).toEqual([
      [1, 2, 'January deposit'],
      [4, 3, 'April withdrawal'],
    ]);
    expect(rows.every((row) => validateRow(row).ok)).toBe(true);
  });

  it('AC-4: fails an entirely blank XLSX because the file contains no header', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Blank');
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const rows = new XlsxFileParser().parse({ kind: 'buffer', buffer })[Symbol.asyncIterator]();

    await expect(rows.next()).rejects.toMatchObject({ code: 'INVALID_HEADER' });
  });

  it('AC-8: rejects legacy .xls OLE2 and non-supported binary files by magic bytes', async () => {
    const legacyXls = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);
    expect(() => detectFileTypeFromBuffer(legacyXls)).toThrow(UnrecoverableFileError);
    try {
      detectFileTypeFromBuffer(legacyXls);
    } catch (err: unknown) {
      expect(err).toMatchObject({ code: 'UNSUPPORTED_FILE_TYPE' });
    }

    const pdfBytes = Buffer.from('%PDF-1.7\n1 0 obj\n', 'ascii');
    expect(() => detectFileTypeFromBuffer(pdfBytes)).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED_FILE_TYPE' }),
    );
  });

  it('AC-9: rejects zip bombs exceeding uncompressed size or entry count limits before decompression', async () => {
    const hugeUncompressedZip = buildSyntheticZip([
      { name: '[Content_Types].xml', declaredUncompressedSize: 512 },
      { name: 'xl/worksheets/sheet1.xml', declaredUncompressedSize: 50 * 1024 * 1024 },
    ]);

    await expect(
      inspectZipBufferLimits(hugeUncompressedZip, {
        maxUncompressedBytes: 1024 * 1024,
        maxEntries: 100,
      }),
    ).rejects.toMatchObject({
      name: 'UnrecoverableFileError',
      code: 'ZIP_BOMB_DETECTED',
    });

    const tooManyEntriesZip = buildSyntheticZip([
      { name: '[Content_Types].xml', declaredUncompressedSize: 100 },
      { name: 'xl/a.xml', declaredUncompressedSize: 100 },
      { name: 'xl/b.xml', declaredUncompressedSize: 100 },
      { name: 'xl/c.xml', declaredUncompressedSize: 100 },
    ]);

    const strictParser = new XlsxFileParser({
      maxUncompressedBytes: 10 * 1024 * 1024,
      maxEntries: 3,
    });
    const collect = async (): Promise<void> => {
      for await (const _row of strictParser.parse({ kind: 'buffer', buffer: tooManyEntriesZip })) {
        // Should throw before yielding any row.
      }
    };
    await expect(collect()).rejects.toMatchObject({
      name: 'UnrecoverableFileError',
      code: 'ZIP_BOMB_DETECTED',
    });

    // R-5: Spoofed Central Directory declaring 100 B while real DEFLATE stream inflates to 2 MiB.
    const spoofedBomb = buildSyntheticZip([
      {
        name: '[Content_Types].xml',
        declaredUncompressedSize: 20,
        rawPayload: Buffer.from('<Types/>', 'utf8'),
        deflate: true,
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        declaredUncompressedSize: 100, // Lie in CD!
        rawPayload: Buffer.alloc(2 * 1024 * 1024, 'A'), // Actual inflated size = 2 MiB
        deflate: true,
      },
    ]);

    const runtimeBombParser = new XlsxFileParser({
      maxUncompressedBytes: 512 * 1024,
      maxEntries: 100,
    });
    const parseSpoofed = async (): Promise<void> => {
      for await (const _row of runtimeBombParser.parse({ kind: 'buffer', buffer: spoofedBomb })) {
        // Should throw ZIP_BOMB_DETECTED before ExcelJS runs.
      }
    };
    await expect(parseSpoofed()).rejects.toMatchObject({
      name: 'UnrecoverableFileError',
      code: 'ZIP_BOMB_DETECTED',
    });

    // R-5: Compressed stream spill cap prevents unbounded /tmp disk fill.
    const cappedSpillParser = new XlsxFileParser({
      maxUncompressedBytes: 10 * 1024 * 1024,
      maxCompressedBytes: 1024,
      maxEntries: 100,
    });
    const oversizedStream = Readable.from([Buffer.alloc(4096, 0x50)]);
    const parseOversizedStream = async (): Promise<void> => {
      for await (const _row of cappedSpillParser.parse({
        kind: 'stream',
        stream: oversizedStream,
      })) {
        // Should throw ZIP_BOMB_DETECTED during temp spill.
      }
    };
    await expect(parseOversizedStream()).rejects.toMatchObject({
      name: 'UnrecoverableFileError',
      code: 'ZIP_BOMB_DETECTED',
    });
  });

  it('P7-05 AC-5: parses equivalent modern dates identically across 1900 and 1904 workbooks (native & numeric serials)', async () => {
    const buildWorkbook = async (date1904: boolean, serial: number): Promise<Buffer> => {
      const wb = new ExcelJS.Workbook();
      wb.properties.date1904 = date1904;
      const ws = wb.addWorksheet('Transactions');
      ws.addRow(['date', 'content', 'amount', 'type']);
      const nativeRow = ws.addRow([
        new Date(Date.UTC(2026, 11, 23, 10, 30, 0)),
        'Native date',
        '100.000',
        'Deposit',
      ]);
      nativeRow.getCell(1).numFmt = 'dd/mm/yyyy hh:mm:ss';
      ws.addRow([serial, 'Unstyled serial', '200.000', 'Deposit']);
      return Buffer.from(await wb.xlsx.writeBuffer());
    };

    const buf1900 = await buildWorkbook(false, 46379.4375);
    const buf1904 = await buildWorkbook(true, 44917.4375);

    const parseInstants = async (buffer: Buffer): Promise<string[]> => {
      const parser = new XlsxFileParser();
      const instants: string[] = [];
      for await (const row of parser.parse({ kind: 'buffer', buffer })) {
        const res = validateRow(row);
        expect(res.ok).toBe(true);
        if (res.ok) {
          instants.push(res.transaction.occurredAtIso);
        }
      }
      return instants;
    };

    const instants1900 = await parseInstants(buf1900);
    const instants1904 = await parseInstants(buf1904);
    expect(instants1900).toEqual(['2026-12-23T10:30:00+07:00', '2026-12-23T10:30:00+07:00']);
    expect(instants1904).toEqual(instants1900);
  });

  it('P7-18 AC-18: loads workbook metadata once across many worksheets and scans only header rows during preflight', async () => {
    const wb = new ExcelJS.Workbook();
    for (let s = 1; s <= 6; s += 1) {
      const ws = wb.addWorksheet(`Month_${s}`);
      ws.addRow(['date', 'content', 'amount', 'type']);
      for (let r = 1; r <= 20; r += 1) {
        ws.addRow(['23/12/2026 09:00:00', `Unique text S${s}-R${r}`, '50.000', 'Deposit']);
      }
    }
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    const parser = new XlsxFileParser();
    const rows = [];
    for await (const row of parser.parse({ kind: 'buffer', buffer })) {
      rows.push(row);
    }

    expect(rows).toHaveLength(120);
    expect(rows[0]?.sheetName).toBe('Month_1');
    expect(rows[119]?.sheetName).toBe('Month_6');
    expect(parser.getLastParseStats()).toEqual({
      metadataLoads: 1,
      preflightRowsScanned: 6,
    });
  });

  it('R-7 & R-8: parses namespace-prefixed OOXML (<x:si>, <x:row>) and timezone-less ISO t="d" dates as Vietnam wall-clock time', async () => {
    const workbookXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
      '  <x:sheets><x:sheet name="PrefixedSheet" sheetId="1" r:id="rId1"/></x:sheets>',
      '</x:workbook>',
    ].join('');
    const relsXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
      '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
      '</Relationships>',
    ].join('');
    const sharedStringsXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<x:sst xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="6" uniqueCount="6">',
      '  <x:si><x:t>date</x:t></x:si>',
      '  <x:si><x:t>content</x:t></x:si>',
      '  <x:si><x:t>amount</x:t></x:si>',
      '  <x:si><x:t>type</x:t></x:si>',
      '  <x:si><x:t>Prefixed namespace payment</x:t></x:si>',
      '  <x:si><x:t>Deposit</x:t></x:si>',
      '</x:sst>',
    ].join('');
    const sheetXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
      '  <x:sheetData>',
      '    <x:row r="1">',
      '      <x:c r="A1" t="s"><x:v>0</x:v></x:c>',
      '      <x:c r="B1" t="s"><x:v>1</x:v></x:c>',
      '      <x:c r="C1" t="s"><x:v>2</x:v></x:c>',
      '      <x:c r="D1" t="s"><x:v>3</x:v></x:c>',
      '    </x:row>',
      '    <x:row r="2">',
      '      <x:c r="A2" t="d"><x:v>2026-12-23T10:30:00</x:v></x:c>',
      '      <x:c r="B2" t="s"><x:v>4</x:v></x:c>',
      '      <x:c r="C2"><x:v>150000</x:v></x:c>',
      '      <x:c r="D2" t="s"><x:v>5</x:v></x:c>',
      '    </x:row>',
      '  </x:sheetData>',
      '</x:worksheet>',
    ].join('');

    const zipEntries = [
      { name: 'xl/workbook.xml', xml: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', xml: relsXml },
      { name: 'xl/sharedStrings.xml', xml: sharedStringsXml },
      { name: 'xl/worksheets/sheet1.xml', xml: sheetXml },
    ].map((e) => {
      const payload = Buffer.from(e.xml, 'utf8');
      return {
        name: e.name,
        declaredUncompressedSize: payload.length,
        rawPayload: payload,
        deflate: true,
      };
    });

    const buffer = buildSyntheticZip(zipEntries);
    const rows: RawRow[] = [];
    for await (const row of new XlsxFileParser().parse({ kind: 'buffer', buffer })) {
      rows.push(row);
    }

    expect(rows).toHaveLength(1);
    expect(rows[0]?.sheetName).toBe('PrefixedSheet');
    expect(rows[0]?.rowNo).toBe(2);
    expect(rows[0]?.rawData.content).toBe('Prefixed namespace payment');

    const validated = validateRow(rows[0]!);
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.transaction.occurredAtIso).toBe('2026-12-23T10:30:00+07:00');
      expect(validated.transaction.amount).toBe(150000n);
      expect(validated.transaction.type).toBe('DEPOSIT');
    }
  });
});
