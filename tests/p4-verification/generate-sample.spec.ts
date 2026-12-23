import { createReadStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateRow } from '../../apps/processing-service/src/domain/row-validator.js';
import { CsvFileParser } from '../../apps/processing-service/src/infrastructure/parsers/csv.parser.js';
import { XlsxFileParser } from '../../apps/processing-service/src/infrastructure/parsers/xlsx.parser.js';
import { generateSampleFile, parseCliArgs } from '../../scripts/generate-sample.js';

describe('P4-03 scripts/generate-sample.ts', () => {
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'bankrec-gen-sample-'));
  });

  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('AC-7: streams CSV generation with expected valid and invalid row counts matching domain validator', async () => {
    const outPath = path.join(tmpDir, 'sample-200.csv');
    const result = await generateSampleFile({
      rows: 200,
      format: 'csv',
      errorRate: 0.1,
      outPath,
      sheets: 1,
      useSharedStrings: false,
    });

    expect(result.rows).toBe(200);
    expect(result.validRows).toBe(180);
    expect(result.invalidRows).toBe(20);
    expect(result.bytes).toBeGreaterThan(0);

    const parser = new CsvFileParser();
    let parsedValid = 0;
    let parsedInvalid = 0;
    for await (const rawRow of parser.parse({
      kind: 'stream',
      stream: createReadStream(outPath),
    })) {
      const outcome = validateRow(rawRow);
      if (outcome.ok) {
        parsedValid += 1;
      } else {
        parsedInvalid += 1;
      }
    }
    expect(parsedValid).toBe(180);
    expect(parsedInvalid).toBe(20);
  });

  it('AC-7: streams multi-sheet XLSX generation parseable by XlsxTransactionParser', async () => {
    const outPath = path.join(tmpDir, 'sample-200.xlsx');
    const result = await generateSampleFile({
      rows: 200,
      format: 'xlsx',
      errorRate: 0.05,
      outPath,
      sheets: 2,
      useSharedStrings: true,
    });

    expect(result.rows).toBe(200);
    expect(result.sheets).toBe(2);
    expect(result.validRows).toBe(190);
    expect(result.invalidRows).toBe(10);

    const parser = new XlsxFileParser();
    let parsedValid = 0;
    let parsedInvalid = 0;
    const seenSheets = new Set<number>();
    for await (const rawRow of parser.parse({
      kind: 'stream',
      stream: createReadStream(outPath),
    })) {
      seenSheets.add(rawRow.sheetNo);
      const outcome = validateRow(rawRow);
      if (outcome.ok) {
        parsedValid += 1;
      } else {
        parsedInvalid += 1;
      }
    }
    expect(seenSheets).toEqual(new Set([1, 2]));
    expect(parsedValid).toBe(190);
    expect(parsedInvalid).toBe(10);
  });

  it('AC-7: parses CLI arguments with sensible multi-sheet defaults for 1M XLSX', () => {
    const csvOpts = parseCliArgs(['--rows', '1000000', '--format', 'csv', '--error-rate', '0.01']);
    expect(csvOpts).toMatchObject({
      rows: 1_000_000,
      format: 'csv',
      errorRate: 0.01,
      sheets: 1,
      useSharedStrings: false,
    });

    const xlsxOpts = parseCliArgs(['--rows', '1000000', '--format', 'xlsx', '--shared-strings']);
    expect(xlsxOpts).toMatchObject({
      rows: 1_000_000,
      format: 'xlsx',
      sheets: 2,
      useSharedStrings: true,
    });
  });
});
