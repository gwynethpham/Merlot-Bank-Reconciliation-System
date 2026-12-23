import { z } from 'zod';

export const ROW_ERROR_CODES = [
  'INVALID_DATE',
  'INVALID_CONTENT',
  'INVALID_AMOUNT',
  'INVALID_TYPE',
  'SIGN_TYPE_MISMATCH',
  'INVALID_HEADER',
] as const;

export const RowErrorCodeSchema = z.enum(ROW_ERROR_CODES);
export type RowErrorCode = z.infer<typeof RowErrorCodeSchema>;

export const RowFieldErrorSchema = z.object({
  field: z.string().min(1),
  code: RowErrorCodeSchema,
  message: z.string().min(1),
});

export type RowFieldError = z.infer<typeof RowFieldErrorSchema>;

export const ErrorRowDtoSchema = z.object({
  sheetNo: z.number().int().positive(),
  sheetName: z.string().nullable(),
  rowNo: z.number().int().positive(),
  rawData: z.record(z.string(), z.unknown()),
  errors: z.array(RowFieldErrorSchema).min(1),
});

export type ErrorRowDto = z.infer<typeof ErrorRowDtoSchema>;

export const CursorPagedErrorRowsDtoSchema = z.object({
  jobId: z.uuid(),
  fileName: z.string().min(1).optional(),
  items: z.array(ErrorRowDtoSchema),
  limit: z.number().int().min(1).max(1000),
  nextCursor: z.string().nullable(),
});

export type CursorPagedErrorRowsDto = z.infer<typeof CursorPagedErrorRowsDtoSchema>;

export const PagedErrorRowsDtoSchema = z.object({
  jobId: z.uuid(),
  items: z.array(ErrorRowDtoSchema),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
});

export type PagedErrorRowsDto = z.infer<typeof PagedErrorRowsDtoSchema>;
