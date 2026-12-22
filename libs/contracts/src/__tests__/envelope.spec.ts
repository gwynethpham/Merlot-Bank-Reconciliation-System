import { EnvelopeSchema, ROUTING_KEYS } from '../index.js';

const VALID_ENVELOPE = {
  messageId: '7f0c94f8-8b2f-4e65-9e73-23b9d7400d11',
  type: ROUTING_KEYS.PROCESS_REQUESTED,
  version: 1,
  correlationId: '2c4c7d6e-2f44-4d5e-b922-0e4ad72e1111',
  causationId: null,
  seq: 1,
  occurredAt: '2026-12-22T03:10:00Z',
  payload: { jobId: '2c4c7d6e-2f44-4d5e-b922-0e4ad72e1111' },
};

describe('EnvelopeSchema', () => {
  it('AC-5: parses a valid message envelope', () => {
    const parsed = EnvelopeSchema.parse(VALID_ENVELOPE);
    expect(parsed.messageId).toBe(VALID_ENVELOPE.messageId);
    expect(parsed.correlationId).toBe(VALID_ENVELOPE.correlationId);
    expect(parsed.type).toBe(ROUTING_KEYS.PROCESS_REQUESTED);
    expect(parsed.seq).toBe(1);
  });

  it('AC-5: rejects envelopes missing messageId or correlationId or with invalid fields', () => {
    const withoutMessageId = { ...VALID_ENVELOPE, messageId: undefined };
    const missingMsgRes = EnvelopeSchema.safeParse(withoutMessageId);
    expect(missingMsgRes.success).toBe(false);
    if (!missingMsgRes.success) {
      expect(missingMsgRes.error.issues.some((i) => i.path.includes('messageId'))).toBe(true);
    }

    const withoutCorrelationId = { ...VALID_ENVELOPE, correlationId: undefined };
    const missingCorrRes = EnvelopeSchema.safeParse(withoutCorrelationId);
    expect(missingCorrRes.success).toBe(false);
    if (!missingCorrRes.success) {
      expect(missingCorrRes.error.issues.some((i) => i.path.includes('correlationId'))).toBe(true);
    }

    const invalidSeq = EnvelopeSchema.safeParse({ ...VALID_ENVELOPE, seq: -1 });
    expect(invalidSeq.success).toBe(false);

    const invalidDate = EnvelopeSchema.safeParse({ ...VALID_ENVELOPE, occurredAt: 'not-a-date' });
    expect(invalidDate.success).toBe(false);

    const invalidType = EnvelopeSchema.safeParse({ ...VALID_ENVELOPE, type: 'import.unknown' });
    expect(invalidType.success).toBe(false);
  });
});
