// Card checkout around the edges the happy path does not reach: payments that
// settle after the session completes, the host a buyer returns to, and moving
// the package catalog between Stripe accounts.

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

process.env.STRIPE_SECRET_KEY = "sk_test_stripe_checkout";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_stripe_checkout";

const { default: Stripe } = await import("stripe");
const { default: app } = await import("../../app.js");
const { env } = await import("../../config/env.js");
const { db } = await import("../../db/index.js");
const { creditLedger, creditPackages, organizationDomain, payments, walletBalance } = await import(
  "../../db/schema.js"
);
const { invalidateTenantOrigins } = await import("../../lib/trusted-origins.js");
const { asUser, seedOrg, seedUser } = await import("../../test/factories.js");
const { getStripe } = await import("../billing/stripe.js");
const { syncStripePackages } = await import("../billing/stripe-packages.js");

const stripe = getStripe()!;
const PACKAGE_ID = "pack_checkout_test";
const CREDITS = 50;

beforeAll(async () => {
  await db.insert(creditPackages).values({
    id: PACKAGE_ID,
    credits: CREDITS,
    priceMinor: 2000,
    currency: "USD",
    rail: "stripe",
    stripePriceId: "price_checkout_test",
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Stripe webhook — delayed payment methods", () => {
  async function deliver(type: string, sessionId: string, userId: string, paymentStatus: string) {
    const body = JSON.stringify({
      id: `evt_${randomUUID()}`,
      object: "event",
      type,
      data: {
        object: {
          id: sessionId,
          object: "checkout.session",
          payment_status: paymentStatus,
          metadata: { userId, packageId: PACKAGE_ID },
        },
      },
    });
    const signature = stripe.webhooks.generateTestHeaderString({
      payload: body,
      secret: process.env.STRIPE_WEBHOOK_SECRET as string,
    });
    const res = await app.fetch(
      new Request("http://api.test/api/billing/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": signature },
        body,
      })
    );
    expect(res.status).toBe(200);
  }

  it("credits once the payment settles, and only once", async () => {
    const org = await seedOrg();
    const buyer = await seedUser({ organizationId: org.id });
    const sessionId = `cs_test_${randomUUID()}`;
    await db.insert(payments).values({
      id: randomUUID(),
      userId: buyer.id,
      organizationId: org.id,
      packageId: PACKAGE_ID,
      rail: "stripe",
      externalId: sessionId,
      status: "pending",
      amountMinor: 2000,
      currency: "USD",
      creditsPurchased: CREDITS,
    });
    const credits = async () =>
      (await db.query.walletBalance.findFirst({ where: eq(walletBalance.organizationId, org.id) }))
        ?.credits ?? 0;

    await deliver("checkout.session.completed", sessionId, buyer.id, "unpaid");
    expect(await credits()).toBe(0);

    await deliver("checkout.session.async_payment_succeeded", sessionId, buyer.id, "paid");
    await deliver("checkout.session.async_payment_succeeded", sessionId, buyer.id, "paid");
    expect(await credits()).toBe(CREDITS);
    expect(
      await db.query.creditLedger.findMany({ where: eq(creditLedger.organizationId, org.id) })
    ).toHaveLength(1);
  });
});

describe("POST /api/billing/checkout — return URL", () => {
  async function returnUrls(origin?: string) {
    const create = vi.spyOn(stripe.checkout.sessions, "create").mockResolvedValue({
      id: `cs_test_${randomUUID()}`,
      url: "https://checkout.stripe.test/session",
    } as never);
    const org = await seedOrg();
    const buyer = await seedUser({ organizationId: org.id });
    const res = await asUser(buyer)("/api/billing/checkout", {
      method: "POST",
      json: { packageId: PACKAGE_ID },
      headers: origin ? { Origin: origin } : {},
    });
    expect(res.status).toBe(200);
    const params = create.mock.calls[0]![0]!;
    return [params.success_url, params.cancel_url];
  }

  it("returns to the tenant host the buyer started from", async () => {
    const org = await seedOrg();
    await db.insert(organizationDomain).values({
      id: randomUUID(),
      organizationId: org.id,
      hostname: "checkout-tenant.localhost",
      isPrimary: true,
    });
    invalidateTenantOrigins();

    const origin = "http://checkout-tenant.localhost:3000";
    expect(await returnUrls(origin)).toEqual([
      `${origin}/billing?status=success&session_id={CHECKOUT_SESSION_ID}`,
      `${origin}/billing?status=cancelled`,
    ]);
  });

  it.each([undefined, "https://evil.test"])("falls back to FRONTEND_URL for %s", async (origin) => {
    for (const url of await returnUrls(origin)) {
      expect(url).toMatch(new RegExp(`^${env.FRONTEND_URL}/billing\\?`));
    }
  });
});

describe("syncStripePackages", () => {
  const pkg = {
    id: "pack_sync_test",
    name: "Sync",
    description: "Sync",
    credits: 10,
    priceMinor: 500,
    sortOrder: 9,
  };

  function stubStripe(retrieve: () => Promise<unknown>) {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(stripe.prices, "retrieve").mockImplementation(retrieve as never);
    vi.spyOn(stripe.prices, "list").mockResolvedValue({ data: [] } as never);
    vi.spyOn(stripe.products, "create").mockResolvedValue({ id: "prod_new" } as never);
    return vi.spyOn(stripe.prices, "create").mockResolvedValue({ id: "price_new" } as never);
  }

  async function storedPriceAfter(run: Promise<void>) {
    await run;
    const row = await db.query.creditPackages.findFirst({ where: eq(creditPackages.id, pkg.id) });
    return row?.stripePriceId;
  }

  async function storePrice(stripePriceId: string) {
    const row = { ...pkg, currency: "USD", rail: "stripe", stripePriceId };
    await db
      .insert(creditPackages)
      .values(row)
      .onConflictDoUpdate({ target: creditPackages.id, set: { stripePriceId } });
  }

  it("replaces a price id the current account does not know", async () => {
    await storePrice("price_sandbox");
    stubStripe(() =>
      Promise.reject(
        new Stripe.errors.StripeInvalidRequestError({
          type: "invalid_request_error",
          code: "resource_missing",
          message: "No such price",
        })
      )
    );

    expect(await storedPriceAfter(syncStripePackages(stripe, [pkg]))).toBe("price_new");
  });

  it("leaves a valid price alone", async () => {
    await storePrice("price_live");
    const create = stubStripe(() =>
      Promise.resolve({ id: "price_live", active: true, currency: "usd", unit_amount: 500 })
    );

    expect(await storedPriceAfter(syncStripePackages(stripe, [pkg]))).toBe("price_live");
    expect(create).not.toHaveBeenCalled();
  });

  it("stops on any other Stripe error instead of creating duplicates", async () => {
    await storePrice("price_live");
    const create = stubStripe(() => Promise.reject(new Error("network down")));

    await expect(syncStripePackages(stripe, [pkg])).rejects.toThrow("network down");
    expect(create).not.toHaveBeenCalled();
  });
});
