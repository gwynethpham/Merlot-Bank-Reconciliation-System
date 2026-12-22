import {
  DuplicateWarningDtoSchema,
  ErrorRowDtoSchema,
  IMPORT_JOB_STATUSES,
  JobStatusDtoSchema,
  PagedErrorRowsDtoSchema,
} from '../index.js';

describe('API DTO schemas', () => {
  it('AC-8: validates JobStatusDto for all §3.3 statuses and rejects unknown statuses', () => {
    const baseJob = {
      jobId: '2c4c7d6e-2f44-4d5e-b922-0e4ad72e1111',
      fileName: 'dec.csv',
      fileSize: 102400,
      checksum: 'a'.repeat(64),
      status: 'QUEUED',
      duplicateOf: null,
      uploadedBy: 'backoffice-client',
      attempt: 1,
      validRows: 0,
      invalidRows: 0,
      failureReason: null,
      createdAt: '2026-12-22T03:10:00Z',
      updatedAt: '2026-12-22T03:10:00Z',
      completedAt: null,
    };

    for (const status of IMPORT_JOB_STATUSES) {
      expect(JobStatusDtoSchema.parse({ ...baseJob, status }).status).toBe(status);
    }

    expect(JobStatusDtoSchema.safeParse({ ...baseJob, status: 'UNKNOWN_STATUS' }).success).toBe(
      false,
    );
    expect(JobStatusDtoSchema.safeParse({ ...baseJob, checksum: 'short' }).success).toBe(false);
  });

  it('AC-8: validates DuplicateWarningDto and PagedErrorRowsDto matching §7', () => {
    const dup = DuplicateWarningDtoSchema.parse({
      jobId: 'b2e194f8-8b2f-4e65-9e73-23b9d7400d11',
      status: 'AWAITING_CONFIRMATION',
      message: 'This file has already been imported',
      duplicateOf: {
        jobId: 'a1c994f8-8b2f-4e65-9e73-23b9d7400d11',
        fileName: 'dec.csv',
        validRows: 999998,
      },
    });
    expect(dup.duplicateOf.validRows).toBe(999998);

    const paged = PagedErrorRowsDtoSchema.parse({
      jobId: 'b2e194f8-8b2f-4e65-9e73-23b9d7400d11',
      items: [
        {
          sheetNo: 1,
          sheetName: 'Sheet1',
          rowNo: 42,
          rawData: { date: '31/02/2020 10:00:00', content: 'Bad', amount: '0', type: 'Deposit' },
          errors: [
            { field: 'date', code: 'INVALID_DATE', message: 'Invalid calendar date' },
            { field: 'amount', code: 'INVALID_AMOUNT', message: 'Amount cannot be zero' },
          ],
        },
      ],
      page: 1,
      pageSize: 50,
      total: 1,
    });
    expect(paged.items).toHaveLength(1);

    expect(
      ErrorRowDtoSchema.safeParse({
        sheetNo: 1,
        sheetName: null,
        rowNo: 2,
        rawData: {},
        errors: [],
      }).success,
    ).toBe(false);
  });
});
