import { Readable } from 'node:stream';
import type { ErrorRowDto } from '@bankrec/contracts';
import {
  ERROR_CSV_HEADER,
  NdjsonToCsvReportTransform,
  formatErrorRowAsCsvLine,
  guardFormulaInjection,
} from '../csv-report.transform.js';

describe('CSV Error Report Transform (P3-08: AC-23)', () => {
  it('prefixes leading single quote to formula-injection prefixes (=, +, -, @) on content', () => {
    expect(guardFormulaInjection('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(guardFormulaInjection('+1+1')).toBe("'+1+1");
    expect(guardFormulaInjection('-2+3')).toBe("'-2+3");
    expect(guardFormulaInjection('@cmd')).toBe("'@cmd");
    expect(guardFormulaInjection('Normal transfer')).toBe('Normal transfer');
    expect(guardFormulaInjection('')).toBe('');
  });

  it('preserves raw amount sign verbatim while guarding content and escaping RFC 4180 CSV fields', () => {
    const row: ErrorRowDto = {
      sheetNo: 1,
      sheetName: null,
      rowNo: 2,
      rawData: {
        date: '31/02/2020 10:20:11',
        content: '=HYPERLINK("http://evil.example","click"), note',
        amount: '+100.000',
        type: 'Withdraw',
      },
      errors: [
        { field: 'date', code: 'INVALID_DATE', message: 'Not a valid calendar date' },
        {
          field: 'amount',
          code: 'SIGN_TYPE_MISMATCH',
          message: 'Explicit + amount requires Deposit',
        },
      ],
    };

    const line = formatErrorRowAsCsvLine(row);
    expect(line).toBe(
      `31/02/2020 10:20:11,"'=HYPERLINK(""http://evil.example"",""click""), note",+100.000,Withdraw,INVALID_DATE;SIGN_TYPE_MISMATCH,date: Not a valid calendar date; amount: Explicit + amount requires Deposit`,
    );
  });

  it('P7-07 AC-5 preserves split UTF-8 sequences and a final line without a newline', async () => {
    const row: ErrorRowDto = {
      sheetNo: 1,
      sheetName: null,
      rowNo: 2,
      rawData: { date: 'invalid date', content: 'Giao d\u1ecbch', amount: '100', type: 'Deposit' },
      errors: [{ field: 'date', code: 'INVALID_DATE', message: 'Invalid date' }],
    };
    const bytes = Buffer.from(JSON.stringify(row));
    const characterStart = bytes.indexOf(Buffer.from('\u1ecb'));
    for (const offset of [1, 2]) {
      const split = characterStart + offset;
      const input = Readable.from([bytes.subarray(0, split), bytes.subarray(split)]);
      const output: Buffer[] = [];
      for await (const chunk of input.pipe(new NdjsonToCsvReportTransform())) {
        output.push(chunk as Buffer);
      }
      expect(Buffer.concat(output).toString('utf8')).toBe(
        `${ERROR_CSV_HEADER}${formatErrorRowAsCsvLine(row)}\n`,
      );
    }
  });

  it('P7-10 AC-7 guards specified fields while preserving raw VND literals', () => {
    const row: ErrorRowDto = {
      sheetNo: 1,
      sheetName: null,
      rowNo: 2,
      rawData: { date: '@pending', content: '\tGiao dich', amount: '+pending', type: '-pending' },
      errors: [{ field: 'date', code: 'INVALID_DATE', message: 'Invalid date' }],
    };
    expect(formatErrorRowAsCsvLine(row)).toBe(
      "'@pending,'\tGiao dich,'+pending,'-pending,INVALID_DATE,date: Invalid date",
    );

    for (const amount of ['+100.000', '-50.000', '100000', '1.234.567']) {
      expect(
        formatErrorRowAsCsvLine({ ...row, rawData: { ...row.rawData, amount } }).split(',')[2],
      ).toBe(amount);
    }
    expect(guardFormulaInjection('\rTransfer')).toBe("'\rTransfer");
  });

  it('streams chunked NDJSON error rows to CSV with header first and handles empty streams', async () => {
    const rows: ErrorRowDto[] = [
      {
        sheetNo: 1,
        sheetName: 'Sheet1',
        rowNo: 3,
        rawData: { date: 'bad', content: '-inject', amount: '-50.000', type: 'Deposit' },
        errors: [{ field: 'date', code: 'INVALID_DATE', message: 'Invalid date' }],
      },
      {
        sheetNo: 2,
        sheetName: 'Sheet2',
        rowNo: 5,
        rawData: { date: '21/03/2020 10:00:00', content: 'Regular', amount: '0', type: 'Deposit' },
        errors: [{ field: 'amount', code: 'INVALID_AMOUNT', message: 'Zero is invalid' }],
      },
    ];

    // Deliberately split JSON lines across arbitrary byte boundaries.
    const fullNdjson = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
    const chunks = [fullNdjson.slice(0, 25), fullNdjson.slice(25, 90), fullNdjson.slice(90)];

    const transform = new NdjsonToCsvReportTransform();
    const outputChunks: string[] = [];
    await new Promise<void>((resolve, reject) => {
      Readable.from(chunks)
        .pipe(transform)
        .on('data', (chunk: Buffer) => outputChunks.push(chunk.toString('utf8')))
        .on('end', () => resolve())
        .on('error', reject);
    });

    const csv = outputChunks.join('');
    const lines = csv.trimEnd().split('\n');
    expect(lines).toHaveLength(3);
    expect(`${lines[0]}\n`).toBe(ERROR_CSV_HEADER);
    expect(lines[1]).toContain("'-inject,-50.000,Deposit,INVALID_DATE");
    expect(lines[2]).toContain('Regular,0,Deposit,INVALID_AMOUNT');

    // Empty stream still emits CSV header.
    const emptyTransform = new NdjsonToCsvReportTransform();
    const emptyChunks: string[] = [];
    await new Promise<void>((resolve, reject) => {
      Readable.from([])
        .pipe(emptyTransform)
        .on('data', (chunk: Buffer) => emptyChunks.push(chunk.toString('utf8')))
        .on('end', () => resolve())
        .on('error', reject);
    });
    expect(emptyChunks.join('')).toBe(ERROR_CSV_HEADER);
  });
});
