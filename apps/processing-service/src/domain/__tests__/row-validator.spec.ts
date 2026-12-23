import { MAX_CONTENT_LENGTH, validateRow, type RawCell, type RawRow } from '../index.js';

function textCell(value: string): RawCell {
  return value.trim().length === 0
    ? { kind: 'empty', value: null, rawText: value }
    : { kind: 'text', value, rawText: value };
}

function numberCell(value: number): RawCell {
  return { kind: 'number', value, rawText: String(value) };
}

function dateCell(value: Date): RawCell {
  return { kind: 'date', value, rawText: value.toISOString() };
}

function makeRow(overrides?: Partial<RawRow['cells']>): RawRow {
  const cells: RawRow['cells'] = {
    date: textCell('21/03/2020 10:20:11'),
    content: textCell('Salary payment'),
    amount: textCell('+100.000'),
    type: textCell('Deposit'),
    ...overrides,
  };
  return {
    sheetNo: 1,
    sheetName: 'Sheet1',
    rowNo: 2,
    cells,
    rawData: {
      date: cells.date.rawText,
      content: cells.content.rawText,
      amount: cells.amount.rawText,
      type: cells.type.rawText,
    },
  };
}

describe('P2-01 Domain Row Validator (§6.1)', () => {
  describe('AC-1: VND amount rules, unsigned sign inference, and bigint bounds', () => {
    it('AC-1: parses +100.000, 1.250.000, plain digits, unsigned + Withdraw, -50.000, and whole XLSX numbers', () => {
      const r1 = validateRow(makeRow({ amount: textCell('+100.000'), type: textCell('Deposit') }));
      expect(r1.ok).toBe(true);
      if (r1.ok) {
        expect(r1.transaction.amount).toBe(100000n);
        expect(r1.transaction.type).toBe('DEPOSIT');
      }

      const r2 = validateRow(makeRow({ amount: textCell('1.250.000'), type: textCell('Deposit') }));
      expect(r2.ok).toBe(true);
      if (r2.ok) {
        expect(r2.transaction.amount).toBe(1250000n);
      }

      const r3 = validateRow(makeRow({ amount: textCell('100.000'), type: textCell('Withdraw') }));
      expect(r3.ok).toBe(true);
      if (r3.ok) {
        expect(r3.transaction.amount).toBe(-100000n);
        expect(r3.transaction.type).toBe('WITHDRAW');
      }

      const r4 = validateRow(makeRow({ amount: textCell('-50.000'), type: textCell('Withdraw') }));
      expect(r4.ok).toBe(true);
      if (r4.ok) {
        expect(r4.transaction.amount).toBe(-50000n);
      }

      const r5 = validateRow(makeRow({ amount: textCell('50000'), type: textCell('Deposit') }));
      expect(r5.ok).toBe(true);
      if (r5.ok) {
        expect(r5.transaction.amount).toBe(50000n);
      }

      const r6 = validateRow(makeRow({ amount: numberCell(100000), type: textCell('Withdraw') }));
      expect(r6.ok).toBe(true);
      if (r6.ok) {
        expect(r6.transaction.amount).toBe(-100000n);
      }
    });

    it('AC-1: accepts exact PostgreSQL bigint min/max and rejects overflow, zero, decimals, and bad grouping', () => {
      const maxPos = validateRow(
        makeRow({ amount: textCell('9223372036854775807'), type: textCell('Deposit') }),
      );
      expect(maxPos.ok).toBe(true);

      const minNeg = validateRow(
        makeRow({ amount: textCell('-9223372036854775808'), type: textCell('Withdraw') }),
      );
      expect(minNeg.ok).toBe(true);
      if (minNeg.ok) {
        expect(minNeg.transaction.amount).toBe(-9223372036854775808n);
      }

      const invalidAmounts: Array<{ cell: RawCell; type: string }> = [
        { cell: textCell('0'), type: 'Deposit' },
        { cell: textCell('+0'), type: 'Deposit' },
        { cell: textCell('-0'), type: 'Withdraw' },
        { cell: numberCell(0), type: 'Deposit' },
        { cell: numberCell(100.5), type: 'Deposit' },
        { cell: textCell('1.00.000'), type: 'Deposit' },
        { cell: textCell('1000.000'), type: 'Deposit' },
        { cell: textCell('100.00'), type: 'Deposit' },
        { cell: textCell('9223372036854775808'), type: 'Deposit' },
        { cell: textCell('-9223372036854775809'), type: 'Withdraw' },
        { cell: textCell('abc'), type: 'Deposit' },
      ];

      for (const tc of invalidAmounts) {
        const res = validateRow(makeRow({ amount: tc.cell, type: textCell(tc.type) }));
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.errors.map((e) => e.code)).toContain('INVALID_AMOUNT');
        }
      }
    });
  });

  describe('AC-2: sign vs type mismatch and type normalization', () => {
    it('AC-2: rejects + with Withdraw, - with Deposit, and invalid type values', () => {
      const posWithdraw = validateRow(
        makeRow({ amount: textCell('+100.000'), type: textCell('Withdraw') }),
      );
      expect(posWithdraw.ok).toBe(false);
      if (!posWithdraw.ok) {
        expect(posWithdraw.errors.map((e) => e.code)).toEqual(['SIGN_TYPE_MISMATCH']);
      }

      const negDeposit = validateRow(
        makeRow({ amount: textCell('-100.000'), type: textCell('Deposit') }),
      );
      expect(negDeposit.ok).toBe(false);
      if (!negDeposit.ok) {
        expect(negDeposit.errors.map((e) => e.code)).toEqual(['SIGN_TYPE_MISMATCH']);
      }

      const negNumDeposit = validateRow(
        makeRow({ amount: numberCell(-100), type: textCell('Deposit') }),
      );
      expect(negNumDeposit.ok).toBe(false);
      if (!negNumDeposit.ok) {
        expect(negNumDeposit.errors.map((e) => e.code)).toEqual(['SIGN_TYPE_MISMATCH']);
      }

      const badType = validateRow(makeRow({ type: textCell('Transfer') }));
      expect(badType.ok).toBe(false);
      if (!badType.ok) {
        expect(badType.errors.map((e) => e.code)).toEqual(['INVALID_TYPE']);
      }

      const caseInsensitive = validateRow(
        makeRow({ amount: textCell('250.000'), type: textCell('  dEpOsIt  ') }),
      );
      expect(caseInsensitive.ok).toBe(true);
      if (caseInsensitive.ok) {
        expect(caseInsensitive.transaction.type).toBe('DEPOSIT');
      }
    });
  });

  describe('AC-3: calendar dates, +07:00 timezone, XLSX Date and Excel serial', () => {
    it('AC-3: parses dd/MM/yyyy HH:mm:ss, XLSX native Date, and Excel serial as +07:00 wall-clock and rejects 31/02/2020', () => {
      const textRes = validateRow(makeRow({ date: textCell('21/03/2020 10:20:11') }));
      expect(textRes.ok).toBe(true);
      if (textRes.ok) {
        expect(textRes.transaction.occurredAt.toISOString()).toBe('2020-03-21T03:20:11.000Z');
        expect(textRes.transaction.occurredAtIso).toBe('2020-03-21T10:20:11+07:00');
      }

      const leapOk = validateRow(makeRow({ date: textCell('29/02/2020 23:59:59') }));
      expect(leapOk.ok).toBe(true);
      if (leapOk.ok) {
        expect(leapOk.transaction.occurredAtIso).toBe('2020-02-29T23:59:59+07:00');
      }

      const nativeDateRes = validateRow(
        makeRow({ date: dateCell(new Date(Date.UTC(2020, 2, 21, 10, 20, 11))) }),
      );
      expect(nativeDateRes.ok).toBe(true);
      if (nativeDateRes.ok) {
        expect(nativeDateRes.transaction.occurredAt.toISOString()).toBe('2020-03-21T03:20:11.000Z');
        expect(nativeDateRes.transaction.occurredAtIso).toBe('2020-03-21T10:20:11+07:00');
      }

      const serialRes = validateRow(makeRow({ date: numberCell(43911.43068287037) }));
      expect(serialRes.ok).toBe(true);
      if (serialRes.ok) {
        expect(serialRes.transaction.occurredAt.toISOString()).toBe('2020-03-21T03:20:11.000Z');
        expect(serialRes.transaction.occurredAtIso).toBe('2020-03-21T10:20:11+07:00');
      }

      for (const badDate of [
        textCell('31/02/2020 10:00:00'),
        textCell('29/02/2021 10:00:00'),
        textCell('2020-03-21 10:20:11'),
        textCell('21/03/2020 25:00:00'),
        numberCell(60),
        numberCell(59.9999999),
      ]) {
        const bad = validateRow(makeRow({ date: badDate }));
        expect(bad.ok).toBe(false);
        if (!bad.ok) {
          expect(bad.errors.map((e) => e.code)).toContain('INVALID_DATE');
        }
      }
    });

    it('P7-05 AC-5: supports Excel 1904 date system serials (including serial 0) equivalently to 1900', () => {
      // 2026-12-23 10:30:00 +07:00 => 1900 serial 46379.4375, 1904 serial 44917.4375 (diff 1462 days)
      const res1900 = validateRow(makeRow({ date: numberCell(46379.4375) }));
      const res1904 = validateRow(
        makeRow({
          date: { kind: 'number', value: 44917.4375, rawText: '44917.4375', date1904: true },
        }),
      );
      expect(res1900.ok).toBe(true);
      expect(res1904.ok).toBe(true);
      if (res1900.ok && res1904.ok) {
        expect(res1904.transaction.occurredAtIso).toBe('2026-12-23T10:30:00+07:00');
        expect(res1904.transaction.occurredAt.toISOString()).toBe(
          res1900.transaction.occurredAt.toISOString(),
        );
      }

      // 1904 serial 0 is valid (01/01/1904 00:00:00+07:00); 1900 serial 0 is invalid.
      const zero1904 = validateRow(
        makeRow({ date: { kind: 'number', value: 0, rawText: '0', date1904: true } }),
      );
      expect(zero1904.ok).toBe(true);
      if (zero1904.ok) {
        expect(zero1904.transaction.occurredAtIso).toBe('1904-01-01T00:00:00+07:00');
      }
      const zero1900 = validateRow(makeRow({ date: numberCell(0) }));
      expect(zero1900.ok).toBe(false);

      // 1904 serial 60 is real (01/03/1904, since 1904 is a real leap year).
      const sixty1904 = validateRow(
        makeRow({ date: { kind: 'number', value: 60, rawText: '60', date1904: true } }),
      );
      expect(sixty1904.ok).toBe(true);
      if (sixty1904.ok) {
        expect(sixty1904.transaction.occurredAtIso).toBe('1904-03-01T00:00:00+07:00');
      }
    });
  });

  describe('AC-4: content rules and multi-error collection', () => {
    it('P7-10 AC-7 strips the report escape from leading tab and carriage return content', () => {
      for (const content of ["'\tGiao dich", "'\rGiao dich"]) {
        const result = validateRow(makeRow({ content: textCell(content) }));
        expect(result).toMatchObject({ ok: true, transaction: { content: 'Giao dich' } });
      }
    });

    it('AC-4: strips one leading quote before =, +, -, @, enforces length, and collects all row errors', () => {
      for (const [input, expected] of [
        ["'=SUM(A1)", '=SUM(A1)'],
        ["'@cmd", '@cmd'],
        ["'+100", '+100'],
        ["'-100", '-100'],
        ["''=SUM(A1)", "''=SUM(A1)"],
        ["'normal text", "'normal text"],
      ] as const) {
        const res = validateRow(makeRow({ content: textCell(input) }));
        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.transaction.content).toBe(expected);
        }
      }

      const nulContent = validateRow(makeRow({ content: textCell('hello\0world') }));
      expect(nulContent.ok).toBe(false);
      if (!nulContent.ok) {
        expect(nulContent.errors.map((e) => e.code)).toEqual(['INVALID_CONTENT']);
      }

      const tooLong = validateRow(
        makeRow({ content: textCell('x'.repeat(MAX_CONTENT_LENGTH + 1)) }),
      );
      expect(tooLong.ok).toBe(false);
      if (!tooLong.ok) {
        expect(tooLong.errors.map((e) => e.code)).toEqual(['INVALID_CONTENT']);
      }

      const multiError = validateRow(
        makeRow({
          date: textCell('31/02/2020 10:00:00'),
          content: textCell('   '),
          amount: textCell('0'),
          type: textCell('Unknown'),
        }),
      );
      expect(multiError.ok).toBe(false);
      if (!multiError.ok) {
        expect(multiError.errors.map((e) => e.code)).toEqual([
          'INVALID_DATE',
          'INVALID_CONTENT',
          'INVALID_AMOUNT',
          'INVALID_TYPE',
        ]);
      }
    });
  });
});
