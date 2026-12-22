import type { RowFieldError } from '@bankrec/contracts';
import type { RawCell } from './types.js';

const DATE_TEXT_PATTERN = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/;
const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_EXCEL_SERIAL = 2958465.9999999; // 9999-12-31 23:59:59

export type DateParseResult =
  | { readonly ok: true; readonly occurredAt: Date; readonly occurredAtIso: string }
  | { readonly ok: false; readonly error: RowFieldError };

function invalidDate(message: string): DateParseResult {
  return {
    ok: false,
    error: { field: 'date', code: 'INVALID_DATE', message },
  };
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2:
      return isLeapYear(year) ? 29 : 28;
    default:
      return 0;
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

function buildVietnamDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): DateParseResult {
  if (year < 1 || year > 9999 || month < 1 || month > 12) {
    return invalidDate('Date is outside valid calendar bounds');
  }
  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) {
    return invalidDate(`Invalid calendar date ${pad2(day)}/${pad2(month)}/${pad4(year)}`);
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return invalidDate('Time must be within 00:00:00..23:59:59');
  }

  const utcDate = new Date(0);
  utcDate.setUTCFullYear(year, month - 1, day);
  utcDate.setUTCHours(hour, minute, second, 0);
  const occurredAt = new Date(utcDate.getTime() - VIETNAM_OFFSET_MS);
  const occurredAtIso = `${pad4(year)}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}+07:00`;
  return { ok: true, occurredAt, occurredAtIso };
}

function parseExcelSerialDate(serial: number): DateParseResult {
  if (!Number.isFinite(serial) || serial < 1 || serial > MAX_EXCEL_SERIAL) {
    return invalidDate('Excel date serial number is out of range');
  }

  let wholeDays = Math.floor(serial);
  const fracDay = serial - wholeDays;
  let totalSeconds = Math.round(fracDay * 86400);
  if (totalSeconds >= 86400) {
    wholeDays += 1;
    totalSeconds -= 86400;
  }

  if (wholeDays === 60) {
    // Lotus 1-2-3 bug: Excel serial 60 represents the non-existent 29/02/1900.
    return invalidDate('Invalid Excel serial date (29/02/1900 does not exist)');
  }

  // Excel 1900 system: serials 1..59 count from 1899-12-31; serials >= 61 count from 1899-12-30.
  const baseEpochMs = wholeDays < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  const wallDay = new Date(baseEpochMs + wholeDays * DAY_MS);

  const hour = Math.floor(totalSeconds / 3600);
  const minute = Math.floor((totalSeconds % 3600) / 60);
  const second = totalSeconds % 60;

  return buildVietnamDate(
    wallDay.getUTCFullYear(),
    wallDay.getUTCMonth() + 1,
    wallDay.getUTCDate(),
    hour,
    minute,
    second,
  );
}

/**
 * Parses a transaction date per docs/instruction.md §6.1:
 * - Text: strict dd/MM/yyyy HH:mm:ss, real calendar date, Vietnam time (+07:00)
 * - XLSX native Date cell: UTC wall-clock components read as Vietnam time (+07:00)
 * - XLSX Excel serial number: converted to wall-clock Vietnam time (+07:00)
 */
export function parseTransactionDate(cell: RawCell): DateParseResult {
  if (cell.kind === 'empty' || cell.value === null || cell.value === undefined) {
    return invalidDate('Date is required');
  }

  if (cell.kind === 'date') {
    if (!(cell.value instanceof Date) || Number.isNaN(cell.value.getTime())) {
      return invalidDate('Invalid native date cell');
    }
    // Round to nearest second to neutralize floating-point millisecond jitter from Excel serial conversion.
    const rounded = new Date(Math.round(cell.value.getTime() / 1000) * 1000);
    return buildVietnamDate(
      rounded.getUTCFullYear(),
      rounded.getUTCMonth() + 1,
      rounded.getUTCDate(),
      rounded.getUTCHours(),
      rounded.getUTCMinutes(),
      rounded.getUTCSeconds(),
    );
  }

  if (cell.kind === 'number') {
    if (typeof cell.value !== 'number') {
      return invalidDate('Invalid numeric date cell');
    }
    return parseExcelSerialDate(cell.value);
  }

  if (typeof cell.value !== 'string') {
    return invalidDate('Date must be text, native date, or Excel serial number');
  }

  const trimmed = cell.value.trim();
  const match = DATE_TEXT_PATTERN.exec(trimmed);
  if (!match) {
    return invalidDate('Date must match dd/MM/yyyy HH:mm:ss');
  }

  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  return buildVietnamDate(year, month, day, hour, minute, second);
}
