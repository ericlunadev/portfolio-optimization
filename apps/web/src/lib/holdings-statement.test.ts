import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import readExcelFile from "read-excel-file/node";
import {
  coverageStatus,
  formatDateOnly,
  HoldingsStatementError,
  parseCsv,
  parseLocaleNumber,
  parseResumenRows,
  parseStatementAmount,
  pickResumenSheet,
  weightsByValue,
} from "./holdings-statement";

// A made-up account laid out like the broker's real export: an "Información"
// sheet first, then "Resumen", then one movements sheet per instrument.
const FIXTURE = fileURLToPath(new URL("./__fixtures__/resumen-sample.xlsx", import.meta.url));

function errorCode(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof HoldingsStatementError ? error.code : "other";
  }
}

describe("parseStatementAmount", () => {
  it("reads the ledger's sign: a negative stored balance is held by the client", () => {
    expect(parseStatementAmount(-2564550)).toBe(2564550);
    expect(parseStatementAmount(195443.34)).toBe(-195443.34);
  });

  it("reads the A/D suffix of a displayed cell", () => {
    expect(parseStatementAmount("1.079.700,00 A")).toBe(1079700);
    expect(parseStatementAmount("195.443,34 D")).toBe(-195443.34);
  });

  it("gives up on what is not a number", () => {
    expect(parseStatementAmount("")).toBeNull();
    expect(parseStatementAmount("n/a")).toBeNull();
    expect(parseStatementAmount(null)).toBeNull();
  });
});

describe("parseLocaleNumber", () => {
  it.each([
    ["1.079.700,00", 1079700],
    ["1,079,700.00", 1079700],
    ["1077,2", 1077.2],
    ["1077.2", 1077.2],
    ["4.800.000", 4800000],
    ["-590", -590],
  ])("%s → %d", (text, expected) => {
    expect(parseLocaleNumber(text)).toBe(expected);
  });
});

describe("parseResumenRows", () => {
  const header = ["Unidad", "Lugar", "Estado", "Liquidado", "Por Liquidar", "Total", "Precio", "Importe"];

  it("merges a ticker's custody and collateral lines and keeps cash apart", () => {
    const parsed = parseResumenRows([
      header,
      ["ARS", "[Local] Local", "DIS", 100, 0, 100, 1, 100],
      ["[00534] GGAL - GRUPO F. GALICIA S.A.", "[CV] Caja de Valores", "DIS", -10, 0, -10, 50, -500],
      ["[00534] GGAL - GRUPO F. GALICIA S.A.", "[XMEV] Garantías", "GAR", -2, 0, -2, 50, -100],
      ["[30038] BYMA - BOLSAS Y MERC. ARG.", "[CV] Caja de Valores", "DIS", -4, 0, -4, 100, -400],
    ]);

    expect(parsed.holdings).toEqual([
      { ticker: "GGAL", symbol: "GGAL.BA", name: "GRUPO F. GALICIA S.A.", quantity: 12, value: 600 },
      { ticker: "BYMA", symbol: "BYMA.BA", name: "BOLSAS Y MERC. ARG.", quantity: 4, value: 400 },
    ]);
    expect(parsed.cash).toEqual([{ currency: "ARS", amount: -100 }]);
  });

  it("finds the header below a title line", () => {
    const parsed = parseResumenRows([
      ["Resumen de cuenta"],
      header,
      ["[00457] PAMP - PAMPA HOLDING S.A.", "[CV] Caja de Valores", "DIS", -1, 0, -1, 10, -10],
    ]);
    expect(parsed.holdings.map((holding) => holding.ticker)).toEqual(["PAMP"]);
  });

  it("lists a security with no long position as not held", () => {
    const parsed = parseResumenRows([
      header,
      ["[00457] PAMP - PAMPA HOLDING S.A.", "[CV] Caja de Valores", "DIS", -1, 0, -1, 10, -10],
      ["[00710] YPFD - YPF S.A.", "[CV] Caja de Valores", "DIS", 0, 0, 0, 6000, 0],
    ]);
    expect(parsed.notHeld).toEqual(["YPFD"]);
  });

  it("refuses a sheet without the Unidad and Importe columns", () => {
    expect(errorCode(() => parseResumenRows([["Fecha", "Detalle"], ["01/12/2026", "x"]]))).toBe(
      "missingColumns"
    );
  });

  it("refuses a statement that holds no securities", () => {
    expect(errorCode(() => parseResumenRows([header, ["ARS", "[Local] Local", "DIS", 1, 0, 1, 1, 1]]))).toBe(
      "noHoldings"
    );
  });
});

describe("weightsByValue", () => {
  it("sums to exactly 100 with the remainder on the largest position", () => {
    const weights = weightsByValue([{ value: 1 }, { value: 1 }, { value: 1 }]).map((h) => h.weight);
    expect(weights).toEqual([33.34, 33.33, 33.33]);
    expect(weights.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 10);
  });
});

describe("parseCsv", () => {
  it("splits an es-AR export on semicolons and honours quotes", () => {
    const rows = parseCsv('Unidad;Importe\r\n"[00534] GGAL - GRUPO; F.";"2.564.550,00 A"\r\n');
    expect(rows).toEqual([
      ["Unidad", "Importe"],
      ["[00534] GGAL - GRUPO; F.", "2.564.550,00 A"],
    ]);
  });

  it("reads a CSV export end to end", () => {
    const parsed = parseResumenRows(
      parseCsv(
        [
          "Unidad;Lugar;Estado;Liquidado;Por Liquidar;Total;Precio;Importe",
          "ARS;[Local] Local;DIS;195.443,34 D;0,00 D;195.443,34 D;1;195.443,34 D",
          "[00322] CEPU - CENTRAL PUERTO S.A.;[CV] Caja de Valores;DIS;590,00 A;0,00 D;590,00 A;1830;1.079.700,00 A",
        ].join("\n")
      )
    );
    expect(parsed.holdings).toEqual([
      { ticker: "CEPU", symbol: "CEPU.BA", name: "CENTRAL PUERTO S.A.", quantity: 590, value: 1079700 },
    ]);
  });
});

describe("the broker's workbook", () => {
  it("is read from its Resumen sheet, not the first one", async () => {
    const sheets = await readExcelFile(FIXTURE);
    const parsed = parseResumenRows(pickResumenSheet(sheets).data as unknown[][]);

    expect(parsed.holdings.map((h) => [h.symbol, h.value])).toEqual([
      ["AE38.BA", 1000000],
      ["GGAL.BA", 600000],
      ["AMZN.BA", 300000],
      ["PAMP.BA", 200000],
    ]);
    expect(parsed.cash).toEqual([
      { currency: "ARS", amount: -50000 },
      { currency: "USD", amount: 1500 },
    ]);
    expect(parsed.notHeld).toEqual(["YPFD"]);
    expect(weightsByValue(parsed.holdings).map((h) => h.weight)).toEqual([47.62, 28.57, 14.29, 9.52]);
  });

  it("refuses a workbook with several sheets and no Resumen", () => {
    expect(
      errorCode(() => pickResumenSheet([{ sheet: "Información" }, { sheet: "Movimientos" }]))
    ).toBe("noResumenSheet");
  });
});

describe("coverageStatus", () => {
  const coverage = (points: number, firstDate: string | null) => ({
    ticker: "X.BA",
    points,
    firstDate,
    lastDate: firstDate,
  });

  it("calls a ticker without two closes unpriced", () => {
    expect(coverageStatus(coverage(0, null), "2021-01-01")).toBe("unpriced");
    expect(coverageStatus(coverage(1, "2026-12-15"), "2021-01-01")).toBe("unpriced");
  });

  it("calls a history that starts months into the window short", () => {
    expect(coverageStatus(coverage(400, "2025-01-27"), "2021-01-01")).toBe("short");
  });

  it("forgives a listing that opens in the window's first month", () => {
    expect(coverageStatus(coverage(1200, "2021-01-04"), "2021-01-01")).toBe("priced");
  });

  it("knows nothing before the check answers", () => {
    expect(coverageStatus(undefined, "2021-01-01")).toBe("unknown");
  });
});

describe("formatDateOnly", () => {
  it("prints DD/MM/YYYY", () => {
    expect(formatDateOnly("2025-01-27")).toBe("27/01/2025");
  });
});
