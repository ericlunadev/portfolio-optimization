import type { PricePoint } from "./market-data.js";

export interface AlignedPrices {
  /** Dates every series has a close for, oldest first. */
  dates: string[];
  /** Closes on those dates, indexed `[series][day]` in the caller's order. */
  closes: number[][];
}

/**
 * Restricts price series to the dates they all share.
 *
 * Exchanges keep different holidays, so the nth bar of a BYMA listing and the
 * nth bar of a NYSE one are generally different days. This has to happen on
 * prices, before returns are taken: a return spans two dates, so dropping
 * unmatched returns afterwards would pair a one-day move with a two-day one.
 *
 * One empty series leaves no common dates at all.
 */
export function alignPricesByDate(series: PricePoint[][]): AlignedPrices {
  if (series.length === 0) return { dates: [], closes: [] };

  const closesByDate = series.map(
    (prices) => new Map(prices.map((point) => [point.date, point.close]))
  );
  const dates = [...closesByDate[0].keys()]
    .filter((date) => closesByDate.every((closes) => closes.has(date)))
    .sort();

  return {
    dates,
    closes: closesByDate.map((closes) => dates.map((date) => closes.get(date)!)),
  };
}
