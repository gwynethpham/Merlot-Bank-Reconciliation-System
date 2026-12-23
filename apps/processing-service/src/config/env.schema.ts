import { BaseServiceEnvSchema } from '@bankrec/common';
import { z } from 'zod';

export const ProcessingServiceEnvSchema = BaseServiceEnvSchema.extend({
  PROCESSING_SERVICE_PORT: z.coerce.number().int().min(1).max(65535).default(3003),
  POSTGRES_HOST: z.string().min(1).default('127.0.0.1'),
  POSTGRES_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  POSTGRES_DB: z.string().min(1).default('bankrec'),
  POSTGRES_SSL: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  POSTGRES_SSL_CA_PATH: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  LEDGER_DB_USER: z.string().min(1).default('ledger_svc'),
  LEDGER_DB_PASSWORD: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  S3_ENDPOINT: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  S3_REGION: z.string().min(1).default('ap-southeast-1'),
  S3_BUCKET: z.string().min(1).default('bankrec-imports'),
  S3_ACCESS_KEY: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  S3_SECRET_KEY: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  S3_FORCE_PATH_STYLE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  INTERNAL_API_TOKEN: z.string().min(1).optional(),
  INTERNAL_TOKEN: z.string().min(1).optional(),
  BATCH_SIZE: z.coerce.number().int().min(1).max(100_000).default(10_000),
  BATCH_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .default(32 * 1024 * 1024),
  CSV_MAX_RECORD_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .default(1024 * 1024),
  PREFETCH: z.coerce.number().int().min(1).max(100).default(1),
  LEASE_DURATION_MS: z.coerce.number().int().min(5_000).max(3_600_000).default(120_000),
  OUTBOX_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(500),
  OUTBOX_BATCH: z.coerce.number().int().min(1).max(1000).default(50),
  XLSX_MAX_UNCOMPRESSED_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .default(500 * 1024 * 1024),
  XLSX_MAX_ENTRIES: z.coerce.number().int().min(1).default(1000),
  WORKER_ID: z.string().min(1).optional(),
  ENABLE_WORKERS: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
}).superRefine((data, ctx) => {
  if (!data.INTERNAL_API_TOKEN && !data.INTERNAL_TOKEN) {
    ctx.addIssue({
      code: 'custom',
      path: ['INTERNAL_API_TOKEN'],
      message: 'INTERNAL_API_TOKEN (or INTERNAL_TOKEN) must be set',
    });
  }
  const hasAccessKey = Boolean(data.S3_ACCESS_KEY);
  const hasSecretKey = Boolean(data.S3_SECRET_KEY);
  if (hasAccessKey !== hasSecretKey) {
    ctx.addIssue({
      code: 'custom',
      path: hasAccessKey ? ['S3_SECRET_KEY'] : ['S3_ACCESS_KEY'],
      message: 'S3_ACCESS_KEY and S3_SECRET_KEY must both be provided or both omitted',
    });
  }
  if (data.S3_ENDPOINT && (!hasAccessKey || !hasSecretKey)) {
    ctx.addIssue({
      code: 'custom',
      path: ['S3_ACCESS_KEY'],
      message: 'S3_ACCESS_KEY and S3_SECRET_KEY are required when S3_ENDPOINT is set',
    });
  }
});

export type ProcessingServiceEnv = z.infer<typeof ProcessingServiceEnvSchema>;
