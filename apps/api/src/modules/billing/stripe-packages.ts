// The card packages we sell, and the sync that points each `credit_packages`
// row at a price in whichever Stripe account the configured key belongs to.
//
// Price ids are per account and per mode: a sandbox id means nothing to a live
// key. So "the row already has a price id" does not prove the row is usable,
// and the sync asks Stripe instead of trusting the column.

import { eq } from "drizzle-orm";
import Stripe from "stripe";
import { db } from "../../db/index.js";
import { creditPackages } from "../../db/schema.js";

export type StripePackage = {
  id: string;
  name: string;
  description: string;
  credits: number;
  priceMinor: number; // USD cents
  sortOrder: number;
};

export const STRIPE_PACKAGES: StripePackage[] = [
  { id: "pack_starter", name: "Starter — 10 créditos", description: "10 corridas de optimización", credits: 10, priceMinor: 500, sortOrder: 1 },
  { id: "pack_pro", name: "Pro — 50 créditos", description: "50 corridas de optimización", credits: 50, priceMinor: 2000, sortOrder: 2 },
  { id: "pack_power", name: "Power — 200 créditos", description: "200 corridas de optimización", credits: 200, priceMinor: 7000, sortOrder: 3 },
];

function sells(price: Stripe.Price, pkg: StripePackage): boolean {
  return price.active && price.currency === "usd" && price.unit_amount === pkg.priceMinor;
}

/** The stored price if this account has it and it still charges the right amount. */
async function storedPrice(
  stripe: Stripe,
  priceId: string,
  pkg: StripePackage
): Promise<Stripe.Price | null> {
  try {
    const price = await stripe.prices.retrieve(priceId);
    return sells(price, pkg) ? price : null;
  } catch (err) {
    // Only "no such price" means a different account or mode. A bad key or an
    // outage must stop the run, not create duplicate products.
    if (err instanceof Stripe.errors.StripeError && err.code === "resource_missing") return null;
    throw err;
  }
}

async function findOrCreatePrice(stripe: Stripe, pkg: StripePackage): Promise<Stripe.Price> {
  // The lookup key lets a second database on the same account, or a run that
  // died before writing its row, reuse the price.
  const { data } = await stripe.prices.list({ lookup_keys: [pkg.id], active: true, limit: 1 });
  if (data[0] && sells(data[0], pkg)) return data[0];

  const product = await stripe.products.create({
    name: pkg.name,
    description: pkg.description,
    metadata: { packageId: pkg.id },
  });
  return stripe.prices.create({
    product: product.id,
    unit_amount: pkg.priceMinor,
    currency: "usd",
    lookup_key: pkg.id,
    transfer_lookup_key: true,
    metadata: { packageId: pkg.id },
  });
}

export async function syncStripePackages(
  stripe: Stripe,
  packages: StripePackage[] = STRIPE_PACKAGES
): Promise<void> {
  for (const pkg of packages) {
    const existing = await db.query.creditPackages.findFirst({
      where: eq(creditPackages.id, pkg.id),
    });
    if (existing?.stripePriceId && (await storedPrice(stripe, existing.stripePriceId, pkg))) {
      console.log(`✓ ${pkg.id}: ${existing.stripePriceId} is valid, skipping`);
      continue;
    }

    const price = await findOrCreatePrice(stripe, pkg);
    const values = {
      credits: pkg.credits,
      priceMinor: pkg.priceMinor,
      currency: "USD",
      stripePriceId: price.id,
      sortOrder: pkg.sortOrder,
      isActive: true,
    };
    await db
      .insert(creditPackages)
      .values({ id: pkg.id, rail: "stripe", ...values })
      .onConflictDoUpdate({ target: creditPackages.id, set: values });
    console.log(`✓ ${pkg.id}: ${existing?.stripePriceId ?? "(none)"} -> ${price.id}`);
  }
}
