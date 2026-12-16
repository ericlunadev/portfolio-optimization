// The broker statement import: the tenant switch that offers it, and the price
// coverage check it runs before a statement's positions reach the asset form.
//
// The price provider is mocked: the test pins what the route reports for a
// ticker with history, one with a single print and one with none, which is the
// spread a real Argentine statement has (equities, a fresh CEDEAR, a bond).

import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "../../db/index.js";
import { organizationSettings } from "../../db/schema.js";
import { asAnonymous, asUser, seedOrg, seedUser } from "../../test/factories.js";

const fetchTickerPrices = vi.hoisted(() => vi.fn());
vi.mock("../../lib/market-data.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/market-data.js")>()),
  fetchTickerPrices,
}));

async function seedAnalyst(holdingsImportEnabled?: boolean) {
  const org = await seedOrg();
  if (holdingsImportEnabled !== undefined) {
    await db
      .update(organizationSettings)
      .set({ holdingsImportEnabled })
      .where(eq(organizationSettings.organizationId, org.id));
  }
  return seedUser({ organizationId: org.id });
}

function postCoverage(fetcher: ReturnType<typeof asAnonymous>, body: unknown) {
  return fetcher("/api/historical/coverage", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("holdings import switch", () => {
  it("is off unless the tenant has it", async () => {
    const analyst = await seedAnalyst();
    const res = await asUser(analyst)("/api/organizations/settings");
    expect((await res.json()).holdingsImportEnabled).toBe(false);
  });

  it("is on for a tenant that has it", async () => {
    const analyst = await seedAnalyst(true);
    const res = await asUser(analyst)("/api/organizations/settings");
    expect((await res.json()).holdingsImportEnabled).toBe(true);
  });
});

describe("POST /api/historical/coverage", () => {
  const window = { period1: "2021-01-01", period2: "2026-11-30" };

  it("requires a session", async () => {
    const res = await postCoverage(asAnonymous(), { tickers: ["GGAL.BA"], ...window });
    expect(res.status).toBe(401);
  });

  it("reports each ticker's history over the requested window", async () => {
    fetchTickerPrices.mockResolvedValueOnce(
      new Map([
        [
          "GGAL.BA",
          [
            { date: "2021-01-04", close: 100 },
            { date: "2026-11-30", close: 5000 },
          ],
        ],
        ["VIST.BA", [{ date: "2026-11-30", close: 28000 }]],
        ["AE38.BA", []],
      ])
    );

    const analyst = await seedAnalyst(true);
    const res = await postCoverage(asUser(analyst), {
      tickers: ["GGAL.BA", "VIST.BA", "AE38.BA", "GGAL.BA"],
      ...window,
    });

    expect(res.status).toBe(200);
    expect(fetchTickerPrices).toHaveBeenLastCalledWith(
      ["GGAL.BA", "VIST.BA", "AE38.BA"],
      window.period1,
      window.period2
    );
    expect(await res.json()).toEqual({
      coverage: [
        { ticker: "GGAL.BA", points: 2, firstDate: "2021-01-04", lastDate: "2026-11-30" },
        { ticker: "VIST.BA", points: 1, firstDate: "2026-11-30", lastDate: "2026-11-30" },
        { ticker: "AE38.BA", points: 0, firstDate: null, lastDate: null },
      ],
    });
  });

  it("says the provider is down rather than calling every ticker unpriceable", async () => {
    fetchTickerPrices.mockRejectedValueOnce(new Error("timeout"));
    const analyst = await seedAnalyst(true);

    const res = await postCoverage(asUser(analyst), { tickers: ["GGAL.BA"], ...window });
    expect(res.status).toBe(503);
  });

  it("refuses a malformed window", async () => {
    const analyst = await seedAnalyst(true);
    const res = await postCoverage(asUser(analyst), { tickers: ["GGAL.BA"], period1: "01/01/2021", period2: "x" });
    expect(res.status).toBe(400);
  });
});
