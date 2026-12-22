import { z } from 'zod';

export const DuplicateOfSummarySchema = z.object({
  jobId: z.uuid(),
  fileName: z.string().min(1),
  validRows: z.number().int().nonnegative(),
});

export type DuplicateOfSummary = z.infer<typeof DuplicateOfSummarySchema>;

export const DuplicateWarningDtoSchema = z.object({
  jobId: z.uuid(),
  status: z.literal('AWAITING_CONFIRMATION'),
  message: z.string().min(1),
  duplicateOf: DuplicateOfSummarySchema,
});

export type DuplicateWarningDto = z.infer<typeof DuplicateWarningDtoSchema>;
