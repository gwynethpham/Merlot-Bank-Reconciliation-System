import ExcelJS from 'exceljs';

export async function buildMultiSheetXlsxBuffer(rowsPerSheet: number): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  for (const [idx, name] of [
    [1, 'SheetA'],
    [2, 'SheetB'],
  ] as const) {
    const ws = wb.addWorksheet(name);
    ws.addRow(['date', 'content', 'amount', 'type']);
    for (let r = 1; r <= rowsPerSheet; r += 1) {
      ws.addRow([
        `21/03/2020 10:20:${String(r % 60).padStart(2, '0')}`,
        `Sheet ${idx} row ${r}`,
        idx === 1 ? '+100.000' : '-50.000',
        idx === 1 ? 'Deposit' : 'Withdraw',
      ]);
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
