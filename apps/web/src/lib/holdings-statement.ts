// Reads a broker's account statement — the "Resumen" sheet of the holdings
// report an Argentine ALyC's back office exports — into the positions a
// portfolio starts from. Pure: no DOM and no file reading, so the node test
// environment covers it. Reading the file itself is `holdings-file.ts`.
//
// The sheet is a ledger, one row per instrument and custody place:
//
//   Unidad                                  Lugar                 … Total  Precio  Importe
//   ARS                                     [Local] Local         … 195443 1       195443
//   [00534] GGAL - GRUPO F. GALICIA S.A.    [CV] Caja de Valores  … -556   4612.5  -2564550
//
// Balances follow the broker's side of the books: what the broker holds for
// the client is a credit ("A", acreedor), exported as a negative number; what
// the client owes is a debit ("D", deudor), exported positive. A held position
// is therefore one whose `Importe` is negative.

/** A security the client holds, merged across custody places. */
export interface StatementHolding {
  /** The BYMA ticker as the statement prints it: `GGAL`, `TGSU2`, `AE38`. */
  ticker: string;
  /** The Yahoo-style symbol prices are fetched under: `GGAL.BA`. */
  symbol: string;
  name: string;
  quantity: number;
  /** Market value in the statement's valuation currency (pesos). */
  value: number;
}

/** A cash line. Reported so the user sees it was left out, never allocated. */
export interface StatementCash {
  currency: string;
  /** Positive when the client holds it, negative when they owe it. */
  amount: number;
}

export interface ParsedStatement {
  holdings: StatementHolding[];
  cash: StatementCash[];
  /** Securities the statement lists with no long position (owed, or zero). */
  notHeld: string[];
}

export type HoldingsStatementErrorCode =
  | "unreadable"
  | "noResumenSheet"
  | "missingColumns"
  | "noHoldings";

export class HoldingsStatementError extends Error {
  constructor(readonly code: HoldingsStatementErrorCode) {
    super(code);
    this.name = "HoldingsStatementError";
  }
}

/** Every listed security trades on BYMA, which Yahoo suffixes `.BA`. */
export const BYMA_SUFFIX = ".BA";

/** The sheet the positions live on. The others are per-instrument movements. */
export const RESUMEN_SHEET = "resumen";

/** Lower-case, accent-free and trimmed, so "Información" matches "informacion". */
export function normalizeLabel(value: unknown): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();
}

/**
 * A statement amount as a number in the client's favour.
 *
 * The sheet stores numbers; a CSV export of it stores what the cell shows,
 * `1.079.700,00 A`. Both are read with the broker's sign: a raw negative or an
 * `A` suffix is a credit, so it comes back positive.
 */
export function parseStatementAmount(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? -raw : null;
  if (typeof raw !== "string") return null;

  let text = raw.trim().replace(/\s+/g, " ");
  if (!text) return null;

  let side: "A" | "D" | null = null;
  const suffix = /\s*([AD])$/i.exec(text);
  if (suffix) {
    side = suffix[1].toUpperCase() as "A" | "D";
    text = text.slice(0, suffix.index).trim();
  }

  const number = parseLocaleNumber(text);
  if (number === null) return null;

  // A suffix says whose side the balance is on; a sign alone is the ledger's.
  if (side === "A") return Math.abs(number);
  if (side === "D") return -Math.abs(number);
  return -number;
}

/** `1.079.700,00` and `1,079,700.00` and `1077.2` alike. */
export function parseLocaleNumber(text: string): number | null {
  let cleaned = text.replace(/[\s$]/g, "");
  if (!cleaned) return null;

  const lastComma = cleaned.lastIndexOf(",");
  const lastDot = cleaned.lastIndexOf(".");
  if (lastComma !== -1 && lastDot !== -1) {
    // Whichever separator comes last is the decimal one.
    cleaned =
      lastComma > lastDot
        ? cleaned.replace(/\./g, "").replace(",", ".")
        : cleaned.replace(/,/g, "");
  } else if (lastComma !== -1) {
    // The statement is es-AR: a lone comma is a decimal comma.
    cleaned = cleaned.replace(/,/g, ".");
    if ((cleaned.match(/\./g) ?? []).length > 1) return null;
  } else if ((cleaned.match(/\./g) ?? []).length > 1) {
    // `4.800.000` — several dots can only be thousands.
    cleaned = cleaned.replace(/\./g, "");
  }

  if (!/^[-+]?\d*\.?\d+$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

// `[00534] GGAL - GRUPO F. GALICIA S.A.` → code, ticker, name. The ticker is
// what BYMA lists; the bracketed code is Caja de Valores' own.
const SECURITY_UNIT = /^\[\s*([^\]]+?)\s*\]\s*([A-Za-z0-9]+)\s*-\s*(.*)$/;

// A bare ISO-ish currency code, the way cash lines are labelled.
const CASH_UNIT = /^[A-Za-z]{3,4}$/;

type Columns = { unit: number; amount: number; quantity: number | null };

function findHeader(rows: unknown[][]): { index: number; columns: Columns } | null {
  // A title or account line may sit above the header, so look a few rows down.
  for (let index = 0; index < Math.min(rows.length, 10); index++) {
    const labels = (rows[index] ?? []).map(normalizeLabel);
    const unit = labels.indexOf("unidad");
    const amount = labels.indexOf("importe");
    if (unit === -1 || amount === -1) continue;

    const quantity = labels.indexOf("total");
    return { index, columns: { unit, amount, quantity: quantity === -1 ? null : quantity } };
  }
  return null;
}

/** The positions on a Resumen sheet, given as rows of cells. */
export function parseResumenRows(rows: unknown[][]): ParsedStatement {
  const header = findHeader(rows);
  if (!header) throw new HoldingsStatementError("missingColumns");

  const { columns } = header;
  const holdings = new Map<string, StatementHolding>();
  const cash = new Map<string, number>();
  const listed = new Set<string>();

  for (const row of rows.slice(header.index + 1)) {
    const unit = String(row?.[columns.unit] ?? "").trim();
    if (!unit) continue;

    const amount = parseStatementAmount(row[columns.amount]);
    if (amount === null) continue;

    const security = SECURITY_UNIT.exec(unit);
    if (security) {
      const ticker = security[2].toUpperCase();
      const name = security[3].trim();
      const quantity =
        columns.quantity === null ? 0 : parseStatementAmount(row[columns.quantity]) ?? 0;
      listed.add(ticker);

      // Custody and collateral (garantía) lines of one ticker are one position.
      const existing = holdings.get(ticker);
      if (existing) {
        existing.value += amount;
        existing.quantity += quantity;
      } else {
        holdings.set(ticker, { ticker, symbol: ticker + BYMA_SUFFIX, name, quantity, value: amount });
      }
      continue;
    }

    if (CASH_UNIT.test(unit)) {
      const currency = unit.toUpperCase();
      cash.set(currency, (cash.get(currency) ?? 0) + amount);
    }
  }

  const held = Array.from(holdings.values()).filter((holding) => holding.value > 0);
  if (held.length === 0) throw new HoldingsStatementError("noHoldings");

  return {
    holdings: held.sort((a, b) => b.value - a.value),
    cash: Array.from(cash.entries()).map(([currency, amount]) => ({ currency, amount })),
    notHeld: Array.from(listed).filter((ticker) => !held.some((holding) => holding.ticker === ticker)),
  };
}

/**
 * Percentage weights by market value, rounded to hundredths and summing to
 * exactly 100: the asset form accepts a total within 0.01 of it, and the
 * rounding remainder goes to the largest position, where it matters least.
 */
export function weightsByValue<T extends { value: number }>(
  holdings: T[]
): Array<T & { weight: number }> {
  const total = holdings.reduce((sum, holding) => sum + holding.value, 0);
  if (total <= 0) return holdings.map((holding) => ({ ...holding, weight: 0 }));

  const weighted = holdings.map((holding) => ({
    ...holding,
    weight: Math.round((holding.value / total) * 10_000) / 100,
  }));

  const largest = weighted.reduce(
    (best, holding, index) => (holding.value > weighted[best].value ? index : best),
    0
  );
  const roundedSum = weighted.reduce((sum, holding) => sum + holding.weight, 0);
  weighted[largest].weight = Math.round((weighted[largest].weight + 100 - roundedSum) * 100) / 100;

  return weighted;
}

/**
 * Rows of a CSV export. The delimiter is whichever of `;`, `,` and tab splits
 * the header line most: an es-AR export uses `;`, since `,` is the decimal mark.
 */
export function parseCsv(text: string): string[][] {
  const body = text.replace(/^﻿/, "");
  const firstLine = body.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = [";", "\t", ","].reduce((best, candidate) =>
    firstLine.split(candidate).length > firstLine.split(best).length ? candidate : best
  );

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    if (quoted) {
      if (char === '"' && body[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && body[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

/** The Resumen sheet among a workbook's sheets; a lone sheet is taken as it. */
export function pickResumenSheet<T extends { sheet: string }>(sheets: T[]): T {
  const resumen = sheets.find((sheet) => normalizeLabel(sheet.sheet) === RESUMEN_SHEET);
  if (resumen) return resumen;
  if (sheets.length === 1) return sheets[0];
  throw new HoldingsStatementError("noResumenSheet");
}

/** What `POST /api/historical/coverage` says about one ticker. */
export interface PriceCoverage {
  ticker: string;
  points: number;
  firstDate: string | null;
  lastDate: string | null;
}

/**
 * - `unpriced`: fewer than two closes, so no return can be computed. Left out
 *   by default: the optimizer cannot use it (Argentine sovereign bonds, for one,
 *   are not on the price feed).
 * - `short`: priced, but its history starts well after the chosen window does,
 *   which shortens the window every other asset is measured over.
 * - `unknown`: the check has not answered, or could not.
 */
export type CoverageStatus = "priced" | "short" | "unpriced" | "unknown";

/** A month of slack: listings open mid-month and windows start on the 1st. */
const SHORT_HISTORY_GRACE_DAYS = 31;

export function coverageStatus(coverage: PriceCoverage | undefined, windowStart: string): CoverageStatus {
  if (!coverage) return "unknown";
  if (coverage.points < 2 || !coverage.firstDate) return "unpriced";

  const lateBy = (Date.parse(coverage.firstDate) - Date.parse(windowStart)) / 86_400_000;
  return lateBy > SHORT_HISTORY_GRACE_DAYS ? "short" : "priced";
}

/** `2025-01-27` → `27/01/2025`, without a round trip through a time zone. */
export function formatDateOnly(date: string): string {
  const [year, month, day] = date.split("-");
  return `${day}/${month}/${year}`;
}
