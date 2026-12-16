// Turns a dropped file into positions. Browser-only: it reads a `File`.
//
// The file never leaves the browser. A statement carries the client's name and
// account number, and nothing here needs them, so the parse happens locally and
// only tickers reach the API (for the price coverage check).

import {
  HoldingsStatementError,
  parseCsv,
  parseResumenRows,
  pickResumenSheet,
  type ParsedStatement,
} from "./holdings-statement";

/** What the file input offers. The statement comes as .xlsx; .csv is its export. */
export const HOLDINGS_FILE_ACCEPT =
  ".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv";

function isCsv(file: File): boolean {
  return file.name.toLowerCase().endsWith(".csv") || file.type === "text/csv";
}

export async function readHoldingsFile(file: File): Promise<ParsedStatement> {
  let rows: unknown[][];
  try {
    if (isCsv(file)) {
      rows = parseCsv(await file.text());
    } else {
      // Loaded on demand: only tenants with the import ever need the reader.
      const { default: readExcelFile } = await import("read-excel-file/browser");
      rows = pickResumenSheet(await readExcelFile(file)).data as unknown[][];
    }
  } catch (error) {
    if (error instanceof HoldingsStatementError) throw error;
    throw new HoldingsStatementError("unreadable");
  }

  return parseResumenRows(rows);
}
