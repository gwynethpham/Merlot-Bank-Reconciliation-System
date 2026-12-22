import { Writable } from 'node:stream';
import {
  AppLoggerService,
  createPinoLogger,
  getCorrelationId,
  runWithCorrelationId,
} from '../index.js';

function createMemoryDestination(): { stream: Writable; lines: () => string[] } {
  let buffer = '';
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      buffer += chunk.toString();
      callback();
    },
  });
  return {
    stream,
    lines: () =>
      buffer
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
  };
}

describe('Pino JSON Logger & Correlation Context', () => {
  it('AC-10: emits valid JSON logs with correlationId and redacts secrets and row content', () => {
    const memory = createMemoryDestination();
    const logger = createPinoLogger({
      service: 'processing-service',
      level: 'info',
      destination: memory.stream,
    });

    const jobId = '7f0c94f8-8b2f-4e65-9e73-23b9d7400d11';
    expect(getCorrelationId()).toBeUndefined();

    runWithCorrelationId(jobId, () => {
      expect(getCorrelationId()).toBe(jobId);
      logger.info(
        {
          event: 'batch_processed',
          jobId,
          password: 'super-secret-password',
          password_hash: 'bcrypt-hash-secret',
          client_secret_hash: 'oauth-client-secret-hash',
          refresh_token: 'refresh-tok-secret',
          private_key: '-----BEGIN PRIVATE KEY-----',
          api_key: 'api-key-secret',
          authorization: 'Bearer top-secret-jwt',
          Authorization: 'Bearer cap-secret-jwt',
          'X-Internal-Token': 'internal-tok-secret',
          content: 'PRIVATE CUSTOMER WIRE NOTE 998877',
          rawData: { amount: '+100.000', content: 'SENSITIVE ROW PAYLOAD' },
          nested: {
            token: 'nested-secret-token',
            raw_data: { secret: 'nested-raw-secret' },
          },
        },
        'Batch committed',
      );
    });

    expect(getCorrelationId()).toBeUndefined();

    const rawLines = memory.lines();
    expect(rawLines).toHaveLength(1);
    const rawLine = rawLines[0] ?? '';

    const forbiddenPlaintext = [
      'super-secret-password',
      'bcrypt-hash-secret',
      'oauth-client-secret-hash',
      'refresh-tok-secret',
      'BEGIN PRIVATE KEY',
      'api-key-secret',
      'top-secret-jwt',
      'cap-secret-jwt',
      'internal-tok-secret',
      'PRIVATE CUSTOMER WIRE NOTE 998877',
      'SENSITIVE ROW PAYLOAD',
      'nested-secret-token',
      'nested-raw-secret',
    ];
    for (const secret of forbiddenPlaintext) {
      expect(rawLine).not.toContain(secret);
    }

    const parsed = JSON.parse(rawLine) as Record<string, unknown>;
    expect(parsed['service']).toBe('processing-service');
    expect(parsed['correlationId']).toBe(jobId);
    expect(parsed['password']).toBe('[Redacted]');
    expect(parsed['password_hash']).toBe('[Redacted]');
    expect(parsed['client_secret_hash']).toBe('[Redacted]');
    expect(parsed['refresh_token']).toBe('[Redacted]');
    expect(parsed['private_key']).toBe('[Redacted]');
    expect(parsed['api_key']).toBe('[Redacted]');
    expect(parsed['authorization']).toBe('[Redacted]');
    expect(parsed['Authorization']).toBe('[Redacted]');
    expect(parsed['X-Internal-Token']).toBe('[Redacted]');
    expect(parsed['content']).toBe('[Redacted]');
    expect(parsed['rawData']).toBe('[Redacted]');
    expect((parsed['nested'] as Record<string, unknown>)['token']).toBe('[Redacted]');
    expect((parsed['nested'] as Record<string, unknown>)['raw_data']).toBe('[Redacted]');
  });

  it('AC-10: AppLoggerService preserves Error name, message, and stack when logging Error instances (R-4)', () => {
    const memory = createMemoryDestination();
    const pinoInstance = createPinoLogger({
      service: 'import-service',
      level: 'warn',
      destination: memory.stream,
    });
    const appLogger = new AppLoggerService(pinoInstance);

    appLogger.error(new Error('DB connection lost'), undefined, 'DatabaseAdapter');
    appLogger.warn(new TypeError('Invalid retry delay'), 'RetryPolicy');

    const rawLines = memory.lines();
    expect(rawLines).toHaveLength(2);

    const errorLog = JSON.parse(rawLines[0] ?? '{}') as {
      msg?: string;
      context?: string;
      err?: { type?: string; message?: string; stack?: string };
    };
    expect(errorLog.msg).toBe('DB connection lost');
    expect(errorLog.context).toBe('DatabaseAdapter');
    expect(errorLog.err?.type).toBe('Error');
    expect(errorLog.err?.message).toBe('DB connection lost');
    expect(errorLog.err?.stack).toContain('DB connection lost');

    const warnLog = JSON.parse(rawLines[1] ?? '{}') as {
      msg?: string;
      err?: { type?: string; message?: string };
    };
    expect(warnLog.msg).toBe('Invalid retry delay');
    expect(warnLog.err?.type).toBe('TypeError');
  });
});
