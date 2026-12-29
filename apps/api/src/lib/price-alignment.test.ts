import { describe, expect, it } from "vitest";
import { alignPricesByDate } from "./price-alignment.js";

describe("alignPricesByDate", () => {
  it("keeps only the dates every series has, in caller order and oldest first", () => {
    const { dates, closes } = alignPricesByDate([
      [
        { date: "2024-03-29", close: 12 },
        { date: "2024-03-27", close: 10 },
        { date: "2024-04-01", close: 13 },
      ],
      [
        { date: "2024-03-27", close: 100 },
        { date: "2024-03-28", close: 101 },
        { date: "2024-04-01", close: 103 },
      ],
    ]);

    expect(dates).toEqual(["2024-03-27", "2024-04-01"]);
    expect(closes).toEqual([
      [10, 13],
      [100, 103],
    ]);
  });

  it("has no common dates when one series is empty or there are none", () => {
    expect(alignPricesByDate([[{ date: "2024-03-27", close: 1 }], []])).toEqual({
      dates: [],
      closes: [[], []],
    });
    expect(alignPricesByDate([])).toEqual({ dates: [], closes: [] });
  });
});
