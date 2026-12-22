# Stripe — Setup Guide

How card payments are wired, and how to move them from the sandbox to live.
Implementation: `apps/api/src/modules/billing/` (`routes.ts`, `stripe.ts`,
`stripe-packages.ts`).

A purchase is a one-time Checkout Session. The browser returning to `/billing`
grants nothing: credits land only when Stripe calls
`POST /api/billing/webhooks/stripe`.

## Going live

Sandbox and live share nothing: keys, webhook secret, products and prices are
all separate. Prepare every live value first, then switch steps 4 and 5
together, because checkout fails while the key and the price ids disagree.

1. **Activate the account** in the Stripe dashboard (business details, identity,
   bank account). `charges_enabled` must be true.
2. **Set the public details** customers see: business name, support email, and
   statement descriptor.
3. **Create a live webhook endpoint** at
   `https://portfolio-optimization-vt7k.onrender.com/api/billing/webhooks/stripe`
   with these events:

   | Event | Effect |
   | --- | --- |
   | `checkout.session.completed` | Grants credits if already paid |
   | `checkout.session.async_payment_succeeded` | Grants credits for delayed payment methods |
   | `checkout.session.async_payment_failed` | Marks the payment `failed` |
   | `checkout.session.expired` | Marks the payment `expired` |
   | `charge.refunded`, `charge.dispute.created`, `charge.dispute.funds_withdrawn`, `charge.dispute.closed` | Logged as P1; reverse credits by hand |

4. **Set the Render variables** `STRIPE_SECRET_KEY` (live) and
   `STRIPE_WEBHOOK_SECRET` (the live endpoint's own `whsec_…`), then redeploy.
   Changing a variable through the Render API does not redeploy by itself.
5. **Sync the packages** from `apps/api/`, with the live key and the production
   `DATABASE_URL` / `DATABASE_AUTH_TOKEN` in the environment:

   ```bash
   pnpm seed:billing
   ```

   It must print `Stripe mode: LIVE`. Sandbox price ids are replaced; valid live
   ones are left alone, so it is safe to re-run.
6. **Buy the smallest pack with a real card.** Check that the webhook delivery
   is a 200 in the dashboard and that the credits appear in `/billing`.

Purchases made in the sandbox before the switch stay in the ledger as real
credits. Review them before launch.

## Local testing

```bash
stripe listen --forward-to localhost:8001/api/billing/webhooks/stripe
```

Put the `whsec_…` it prints in `apps/api/.env` and pay with `4242 4242 4242 4242`.

## Refunds and disputes

There is no refund endpoint. After refunding or losing a dispute in the
dashboard, insert a `reason='reversal'` ledger row and adjust the wallet by hand
so that `wallet_balance.credits` still equals the sum of the ledger deltas
(`pnpm check:wallet-drift` verifies it).
