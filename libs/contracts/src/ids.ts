import { v5 as uuidv5 } from 'uuid';
import type { RoutingKey } from './topology.js';

/**
 * Fixed RFC 4122 UUIDv5 namespace for deterministic Bank Reconciliation System message IDs.
 */
export const BANKREC_UUID_NAMESPACE = 'c8a5e1f4-9b3e-4d2c-8a71-5f9e2b3c4d6a';

function assertNonEmptyString(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new RangeError(`${fieldName} must be a non-empty string`);
  }
  return trimmed;
}

function assertPositiveInt(value: number, fieldName: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${fieldName} must be a positive safe integer`);
  }
}

function assertNonNegativeInt(value: number, fieldName: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${fieldName} must be a non-negative safe integer`);
  }
}

/**
 * Deterministic command messageId per docs/instruction.md §5.1 rule 2:
 * uuidv5(jobId + ":" + type + ":" + attempt)
 */
export function commandMessageId(
  jobId: string,
  type: RoutingKey | string,
  attempt: number,
): string {
  const normalizedJobId = assertNonEmptyString(jobId, 'jobId');
  const normalizedType = assertNonEmptyString(type, 'type');
  assertPositiveInt(attempt, 'attempt');

  return uuidv5(`${normalizedJobId}:${normalizedType}:${attempt}`, BANKREC_UUID_NAMESPACE);
}

/**
 * Deterministic resume command messageId per docs/instruction.md §5.1 rule 8:
 * uuidv5(jobId + ":resume:" + attempt + ":" + lastSheetNo + ":" + lastRowNo)
 */
export function resumeMessageId(
  jobId: string,
  attempt: number,
  lastSheetNo: number,
  lastRowNo: number,
): string {
  const normalizedJobId = assertNonEmptyString(jobId, 'jobId');
  assertPositiveInt(attempt, 'attempt');
  assertNonNegativeInt(lastSheetNo, 'lastSheetNo');
  assertNonNegativeInt(lastRowNo, 'lastRowNo');

  return uuidv5(
    `${normalizedJobId}:resume:${attempt}:${lastSheetNo}:${lastRowNo}`,
    BANKREC_UUID_NAMESPACE,
  );
}
