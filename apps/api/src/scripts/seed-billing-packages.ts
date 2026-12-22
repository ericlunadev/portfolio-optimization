// One-shot script: seeds the credit_packages catalog.
//
// - Stripe rows: creates Stripe Products + Prices and stores the priceId.
// - Coinbase Commerce rows: pure DB inserts (Coinbase has no pre-created
//   products — charges are dynamic at checkout time).
//
// Usage (from apps/api):  pnpm seed:billing
//
// Reads STRIPE_SECRET_KEY and DATABASE_URL from the environment; it does not
// load .env. Idempotent: a Stripe row is left alone while its price exists in
// the account the key belongs to, and re-pointed when it does not (that is how
// the sandbox -> live switch works). Crypto rows skip if they already exist.

import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { creditPackages } from "../db/schema.js";
import { env } from "../config/env.js";
import { getStripe } from "../modules/billing/stripe.js";
import { syncStripePackages } from "../modules/billing/stripe-packages.js";

type CryptoSeed = {
  id: string;
  credits: number;
  priceMinor: number; // USD cents (Coinbase converts at checkout)
  sortOrder: number;
};

const CRYPTO_SEED: CryptoSeed[] = [
  { id: "pack_starter_crypto", credits: 10, priceMinor: 500, sortOrder: 1 },
  { id: "pack_pro_crypto", credits: 50, priceMinor: 2000, sortOrder: 2 },
  { id: "pack_power_crypto", credits: 200, priceMinor: 7000, sortOrder: 3 },
];

async function seedFiat(): Promise<void> {
  const stripe = getStripe();
  if (!stripe) {
    console.warn("STRIPE_SECRET_KEY is not set. Skipping Stripe packages.");
    return;
  }

  const mode = env.STRIPE_SECRET_KEY?.includes("_live_") ? "LIVE" : "test";
  console.log(`Stripe mode: ${mode}`);
  await syncStripePackages(stripe);
}

async function seedCrypto(): Promise<void> {
  for (const pkg of CRYPTO_SEED) {
    const existing = await db.query.creditPackages.findFirst({
      where: eq(creditPackages.id, pkg.id),
    });
    if (existing) {
      console.log(`✓ ${pkg.id}: already seeded, skipping`);
      continue;
    }
    await db.insert(creditPackages).values({
      id: pkg.id,
      credits: pkg.credits,
      priceMinor: pkg.priceMinor,
      currency: "USD",
      rail: "coinbase_commerce",
      stripePriceId: null,
      sortOrder: pkg.sortOrder,
      isActive: true,
    });
    console.log(`✓ ${pkg.id}: seeded`);
  }
}

async function main() {
  await seedFiat();
  await seedCrypto();
  console.log("\nDone. Configure STRIPE_WEBHOOK_SECRET and COINBASE_COMMERCE_* secrets, then start the API.");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
