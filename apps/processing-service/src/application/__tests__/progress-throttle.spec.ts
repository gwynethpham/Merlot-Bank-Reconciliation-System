import { ProgressThrottle, computeEventSeq, isAtOrBeforeCheckpoint } from '../progress-throttle.js';

describe('P2-06 Progress Throttle, Monotonic Seq & Checkpoint Pair', () => {
  it('AC-16: emits at most one progress event per second per job and produces strictly monotonic seq', () => {
    let fakeNow = 10_000;
    const throttle = new ProgressThrottle(1000, () => fakeNow);

    expect(throttle.shouldEmit('job-1')).toBe(true);
    fakeNow += 200;
    expect(throttle.shouldEmit('job-1')).toBe(false);
    fakeNow += 799;
    expect(throttle.shouldEmit('job-1')).toBe(false);
    // Independent job is not throttled by job-1
    expect(throttle.shouldEmit('job-2')).toBe(true);

    fakeNow += 1; // 1000ms elapsed for job-1
    expect(throttle.shouldEmit('job-1')).toBe(true);

    throttle.clear('job-1');
    expect(throttle.shouldEmit('job-1')).toBe(true);

    const seqBatch1 = computeEventSeq(1, 10_000, false);
    const seqBatch2 = computeEventSeq(1, 20_000, false);
    const seqTerminal1 = computeEventSeq(1, 20_000, true);
    const seqRetryAttempt2 = computeEventSeq(2, 20_000, false);
    expect(seqBatch2).toBeGreaterThan(seqBatch1);
    expect(seqTerminal1).toBeGreaterThan(seqBatch2);
    expect(seqRetryAttempt2).toBeGreaterThan(seqTerminal1);
  });

  it('compares (sheetNo, rowNo) checkpoint pairs accurately across sheet boundaries', () => {
    expect(isAtOrBeforeCheckpoint(1, 50, 1, 50)).toBe(true);
    expect(isAtOrBeforeCheckpoint(1, 51, 1, 50)).toBe(false);
    expect(isAtOrBeforeCheckpoint(1, 999, 2, 1)).toBe(true);
    expect(isAtOrBeforeCheckpoint(2, 1, 2, 1)).toBe(true);
    expect(isAtOrBeforeCheckpoint(2, 2, 2, 1)).toBe(false);
  });
});
