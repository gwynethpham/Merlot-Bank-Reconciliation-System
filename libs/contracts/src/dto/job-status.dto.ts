import { z } from 'zod';

export const IMPORT_JOB_STATUSES = [
  'UPLOADING',
  'AWAITING_CONFIRMATION',
  'QUEUED',
  'PROCESSING',
  'COMPLETED',
  'COMPLETED_WITH_ERRORS',
  'FAILED',
  'CANCELLED',
] as const;

export const ImportJobStatusSchema = z.enum(IMPORT_JOB_STATUSES);
export type ImportJobStatus = z.infer<typeof ImportJobStatusSchema>;

export const JobStatusDtoSchema = z.object({
  jobId: z.uuid(),
  fileName: z.string().min(1),
  fileSize: z.number().int().nonnegative(),
  checksum: z.string().regex(/^[a-f0-9]{64}$/i, 'Expected 64-character hex SHA-256 checksum'),
  status: ImportJobStatusSchema,
  duplicateOf: z.uuid().nullable(),
  uploadedBy: z.string().min(1),
  attempt: z.number().int().positive(),
  validRows: z.number().int().nonnegative(),
  invalidRows: z.number().int().nonnegative(),
  failureReason: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
});

export type JobStatusDto = z.infer<typeof JobStatusDtoSchema>;
