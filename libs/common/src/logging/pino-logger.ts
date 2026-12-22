import pino, { type DestinationStream, type Logger, type LoggerOptions } from 'pino';
import { getCorrelationId } from './correlation-context.js';

const SENSITIVE_FIELD_NAMES = [
  'password',
  'password_hash',
  'passwordHash',
  'clientSecret',
  'client_secret',
  'clientSecretHash',
  'client_secret_hash',
  'secret',
  'secretKey',
  'secret_key',
  'privateKey',
  'private_key',
  'apiKey',
  'api_key',
  'token',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
  'authorization',
  'Authorization',
  'cookie',
  'Cookie',
  'rawData',
  'raw_data',
  'content',
  'row',
  'rows',
] as const;

const HEADER_REDACT_PATHS = [
  '["x-internal-token"]',
  '["X-Internal-Token"]',
  '["set-cookie"]',
  '["Set-Cookie"]',
  'headers["x-internal-token"]',
  'headers["X-Internal-Token"]',
  'headers["set-cookie"]',
  'headers["Set-Cookie"]',
  'headers.authorization',
  'headers.Authorization',
  'headers.cookie',
  'headers.Cookie',
  'req.headers["x-internal-token"]',
  'req.headers["X-Internal-Token"]',
  'req.headers.authorization',
  'req.headers.Authorization',
  'req.headers.cookie',
  'req.headers.Cookie',
  'res.headers["set-cookie"]',
  'res.headers["Set-Cookie"]',
  'err.where',
  'err.detail',
  'err.internalQuery',
  'err.parameters',
] as const;

export const DEFAULT_REDACT_PATHS: readonly string[] = [
  ...SENSITIVE_FIELD_NAMES,
  ...SENSITIVE_FIELD_NAMES.map((field) => `*.${field}`),
  ...SENSITIVE_FIELD_NAMES.map((field) => `*.*.${field}`),
  ...HEADER_REDACT_PATHS,
];

export interface CreatePinoLoggerOptions {
  service: string;
  level?: string;
  extraRedactPaths?: readonly string[];
  destination?: DestinationStream;
}

export function createPinoLogger(options: CreatePinoLoggerOptions): Logger {
  const redactPaths = [...DEFAULT_REDACT_PATHS, ...(options.extraRedactPaths ?? [])];
  const pinoOptions: LoggerOptions = {
    level: options.level ?? 'info',
    base: { service: options.service },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: redactPaths,
      censor: '[Redacted]',
    },
    mixin() {
      const correlationId = getCorrelationId();
      return correlationId ? { correlationId } : {};
    },
  };

  return options.destination ? pino(pinoOptions, options.destination) : pino(pinoOptions);
}
