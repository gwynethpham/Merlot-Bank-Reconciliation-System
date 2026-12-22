import { commandMessageId, resumeMessageId, ROUTING_KEYS } from '../index.js';

const UUID_V5_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('Deterministic UUIDv5 message IDs', () => {
  const jobId = '2c4c7d6e-2f44-4d5e-b922-0e4ad72e1111';

  it('AC-7: commandMessageId is deterministic for identical inputs and varies with attempt', () => {
    const first = commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 1);
    const second = commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 1);
    const retryAttempt = commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 2);

    expect(first).toMatch(UUID_V5_REGEX);
    expect(first).toBe(second);
    expect(retryAttempt).toMatch(UUID_V5_REGEX);
    expect(retryAttempt).not.toBe(first);
  });

  it('AC-7: resumeMessageId is deterministic for identical checkpoint pairs and varies across sheet/row', () => {
    const first = resumeMessageId(jobId, 1, 2, 10000);
    const second = resumeMessageId(jobId, 1, 2, 10000);
    const nextRow = resumeMessageId(jobId, 1, 2, 20000);
    const nextSheet = resumeMessageId(jobId, 1, 3, 10000);
    const nextAttempt = resumeMessageId(jobId, 2, 2, 10000);

    expect(first).toMatch(UUID_V5_REGEX);
    expect(first).toBe(second);
    expect(nextRow).not.toBe(first);
    expect(nextSheet).not.toBe(first);
    expect(nextAttempt).not.toBe(first);
  });

  it('AC-7: rejects invalid inputs for commandMessageId and resumeMessageId', () => {
    expect(() => commandMessageId('', ROUTING_KEYS.PROCESS_REQUESTED, 1)).toThrow(RangeError);
    expect(() => commandMessageId(jobId, ROUTING_KEYS.PROCESS_REQUESTED, 0)).toThrow(RangeError);
    expect(() => resumeMessageId(jobId, 1, -1, 0)).toThrow(RangeError);
    expect(() => resumeMessageId(jobId, 1, 0, -5)).toThrow(RangeError);
  });
});
