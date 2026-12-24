import { Readable } from 'node:stream';
import { UnrecoverableFileError } from '../../../application/errors.js';
import type { RawRow } from '../../../domain/index.js';
import { CsvFileParser } from '../csv.parser.js';
import { peekStreamFileType } from '../file-type.js';

async function collectRows(iterable: AsyncIterable<RawRow>): Promise<RawRow[]> {
  const rows: RawRow[] = [];
  for await (const row of iterable) {
    rows.push(row);
  }
  return rows;
}

describe('P2-02 CSV Streaming Parser', () => {
  const parser = new CsvFileParser();

  it('AC-5: strips UTF-8 BOM, matches case-insensitive headers, ignores extra columns, and skips blank rows while preserving physical rowNo', async () => {
    const csv = [
      '\uFEFF Date , CONTENT , Amount , Type , error_codes , error_message ',
      '21/03/2020 10:20:11,"\'=SUM(1,2)",+100.000,Deposit,INVALID_CONTENT,previous error',
      '',
      '   ,  ,  ,  ',
      '20/03/2020 20:20:11,Transfer,-50.000,Withdraw,EXTRA1,EXTRA2',
    ].join('\n');

    const rows = await collectRows(
      parser.parse({ kind: 'stream', stream: Readable.from([Buffer.from(csv, 'utf8')]) }),
    );

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      sheetNo: 1,
      sheetName: null,
      rowNo: 2,
      rawData: {
        date: '21/03/2020 10:20:11',
        content: "'=SUM(1,2)",
        amount: '+100.000',
        type: 'Deposit',
      },
    });
    expect(rows[1]).toMatchObject({
      sheetNo: 1,
      sheetName: null,
      rowNo: 5,
      rawData: {
        date: '20/03/2020 20:20:11',
        content: 'Transfer',
        amount: '-50.000',
        type: 'Withdraw',
      },
    });
  });

  it('AC-6: throws UnrecoverableFileError(INVALID_HEADER) when header is missing or incomplete', async () => {
    const missingColumnCsv = 'date,content,amount\n21/03/2020 10:20:11,hello,+100.000\n';

    await expect(
      collectRows(parser.parse({ kind: 'buffer', buffer: Buffer.from(missingColumnCsv, 'utf8') })),
    ).rejects.toMatchObject({
      name: 'UnrecoverableFileError',
      code: 'INVALID_HEADER',
    });

    await expect(
      collectRows(parser.parse({ kind: 'buffer', buffer: Buffer.from('   \n  \n', 'utf8') })),
    ).rejects.toBeInstanceOf(UnrecoverableFileError);
  });

  it('R-1: propagates transient source stream I/O errors without wrapping them into UnrecoverableFileError', async () => {
    let pushedHeader = false;
    const flakySource = new Readable({
      read() {
        if (!pushedHeader) {
          pushedHeader = true;
          this.push('date,content,amount,type\n21/03/2020 10:20:11,Row 1,+100.000,Deposit\n');
          return;
        }
        const netErr = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
        this.destroy(netErr);
      },
    });

    let caught: unknown;
    try {
      await collectRows(parser.parse({ kind: 'stream', stream: flakySource }));
    } catch (err: unknown) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(UnrecoverableFileError);
    expect((caught as { code?: string }).code).toBe('ECONNRESET');
  });

  it('R-7: destroying peekStreamFileType replay stream early destroys source and leaves no dangling drain listeners', async () => {
    let chunksPushed = 0;
    const source = new Readable({
      read() {
        chunksPushed += 1;
        this.push(Buffer.alloc(32 * 1024, 'a'));
        if (chunksPushed > 100) {
          this.push(null);
        }
      },
    });

    const { fileType, stream: replay } = await peekStreamFileType(source);
    expect(fileType).toBe('csv');

    // Allow pump to hit backpressure, then destroy replay early.
    await new Promise((r) => setTimeout(r, 20));
    replay.destroy();
    await new Promise((r) => setTimeout(r, 20));

    expect(source.destroyed).toBe(true);
    expect(replay.listenerCount('drain')).toBe(0);
  });

  it('P7-15 AC-15: rejects CSV records exceeding maxRecordBytes with UnrecoverableFileError(CORRUPT_FILE)', async () => {
    const csv = `date,content,amount,type\n23/12/2026 10:00:00,${'X'.repeat(4096)},100.000,Deposit\n`;
    const parser = new CsvFileParser({ maxRecordBytes: 1024 });
    const collect = async (): Promise<void> => {
      for await (const _row of parser.parse({ kind: 'buffer', buffer: Buffer.from(csv, 'utf8') })) {
        // Expect failure on oversized record
      }
    };

    await expect(collect()).rejects.toMatchObject({
      name: 'UnrecoverableFileError',
      code: 'CORRUPT_FILE',
    });
  });
});
