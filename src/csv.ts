export type CellValue = string | number | boolean;

/**
 * Render spreadsheet rows as RFC 4180 CSV with LF line endings and minimal
 * quoting, so output is deterministic and diff-friendly. Ragged rows are
 * kept exactly as the Sheets API returned them.
 */
export function renderCsv(
  rows: ReadonlyArray<ReadonlyArray<CellValue>>,
): string {
  const lines = rows.map(row => {
    return row
      .map(cell => {
        const text = String(cell);
        return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
      })
      .join(',');
  });
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}
