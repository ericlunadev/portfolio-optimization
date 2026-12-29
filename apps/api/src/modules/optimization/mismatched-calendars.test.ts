import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PricePoint } from "../../lib/market-data.js";

/**
 * Portfolios whose tickers trade on different holiday calendars. Two listings
 * of the same underlying price are the sharpest probe: aligned by date they
 * correlate perfectly, aligned by position they do not.
 */

const { fetchTickerPrices } = vi.hoisted(() => ({ fetchTickerPrices: vi.fn() }));

vi.mock("../../lib/market-data.js", () => ({ fetchTickerPrices }));
vi.mock("../../db/index.js", () => ({ db: {} }));
vi.mock("../../middleware/auth.js", () => ({
  authMiddleware: async (_c: unknown, next: () => Promise<void>) => next(),
}));

const { default: optimization } = await import("./routes.js");
const { getTickerAssumptions } = await import("./service.js");

const DAYS = Array.from({ length: 60 }, (_, t) =>
  new Date(Date.UTC(2024, 0, 1 + t)).toISOString().slice(0, 10)
);
const LOCAL_HOLIDAYS = new Set([DAYS[12], DAYS[13], DAYS[40]]);
const US_HOLIDAYS = new Set([DAYS[20], DAYS[50]]);

const underlying = (t: number) => 100 * Math.exp(0.001 * t + 0.03 * Math.sin(t * t));

function listing(scale: number, holidays: Set<string>): PricePoint[] {
  return DAYS.map((date, t) => ({ date, close: scale * underlying(t) })).filter(
    ({ date }) => !holidays.has(date)
  );
}

const sharedDays = DAYS.filter((date) => !LOCAL_HOLIDAYS.has(date) && !US_HOLIDAYS.has(date));

beforeEach(() => {
  fetchTickerPrices.mockReset().mockResolvedValue(
    new Map([
      ["LOCAL", listing(7, LOCAL_HOLIDAYS)],
      ["US", listing(1, US_HOLIDAYS)],
      ["UNPRICED", []],
    ])
  );
});

describe("getTickerAssumptions across calendars", () => {
  it("pairs returns by date, not by position", async () => {
    const { dailyReturns, corrMatrix, expectedReturns, volatilities } =
      await getTickerAssumptions(["LOCAL", "US"]);

    expect(dailyReturns.map((returns) => returns.length)).toEqual([
      sharedDays.length - 1,
      sharedDays.length - 1,
    ]);
    dailyReturns[0].forEach((value, i) => expect(value).toBeCloseTo(dailyReturns[1][i], 12));
    expect(corrMatrix[0][1]).toBeCloseTo(1, 12);
    expect(expectedReturns[0]).toBeCloseTo(expectedReturns[1], 12);
    expect(volatilities[0]).toBeCloseTo(volatilities[1], 12);
  });
});

describe("POST /cumulative-returns-tickers across calendars", () => {
  async function cumulative(tickers: string[], weights: number[]) {
    const res = await optimization.request("/cumulative-returns-tickers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tickers, weights }),
    });
    expect(res.status).toBe(200);
    const { series } = (await res.json()) as {
      series: { name: string; data: { date: string; value: number }[] }[];
    };
    return series.map(({ data }) => data);
  }

  it("draws only shared dates, so a holiday does not drop a ticker back to 0", async () => {
    const [local, us, portfolio] = await cumulative(["LOCAL", "US"], [0.5, 0.5]);

    expect(portfolio.map(({ date }) => date)).toEqual(sharedDays);
    portfolio.forEach(({ value }, i) => {
      expect(local[i].value).toBeCloseTo(us[i].value, 12);
      expect(value).toBeCloseTo(us[i].value, 12);
    });
  });

  it("keeps a ticker with no prices flat instead of emptying the chart", async () => {
    const [us, unpriced, portfolio] = await cumulative(["US", "UNPRICED"], [0.5, 0.5]);

    expect(us).toHaveLength(DAYS.length - US_HOLIDAYS.size);
    expect(unpriced.every(({ value }) => value === 0)).toBe(true);
    expect(portfolio.at(-1)!.value).toBeCloseTo(us.at(-1)!.value / 2, 12);
  });
});
