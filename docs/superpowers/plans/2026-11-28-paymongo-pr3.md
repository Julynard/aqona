# PayMongo Test Mode (PR 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (owner chose native execution). Steps use checkbox (`- [ ]`) syntax.

**Goal:** Shops pay for Pro or Max by card or Maya through PayMongo Subscriptions (test mode first), with auto-renew, cancel, resume and plan changes behaving as the Billing tab promises.

**Architecture:** A `paymongo` provider next to `simulated` in `src/billing/`. Our own card/Maya page sends card details straight from the browser to PayMongo with the public key (they never reach our server), then the owner lands on the existing "Checking your payment…" page. PayMongo's signed webhook (`/api/billing/webhook/paymongo`) and a server-side read of the subscription both become the same normalized `BillingEvent`s that `applyBillingEvent` already handles once by id.

**Tech Stack:** Cloudflare Workers, D1, PayMongo REST API v1 (Basic auth with the secret key), WebCrypto HMAC-SHA256.

**Spec:** `docs/superpowers/specs/2026-11-28-plan-periods-design.md` ("How a shop pays", "Providers"), plus the PayMongo changes below (owner approved 2026-11-28: "start PR 3 from the docs now").

## What PayMongo changes in the design (owner approved)
1. **No future start.** A PayMongo subscription charges when it's created. A downgrade or change of cycle on a PayMongo subscription uses PayMongo's change of plan, which takes effect at the next billing cycle; we keep the coming plan on our row (`next_plan`, `next_cycle`) and switch when the renewal is paid with that plan's price. With no PayMongo subscription to change (free time, an outside payment), the owner pays now and the new period starts when the current paid time ends.
2. **Cancelling at PayMongo is immediate.** "Cancel auto-renew" only marks our row. When PayMongo announces the next invoice (`subscription.invoice.created`, about a day before the charge; `.finalized` as a second chance), we cancel it at PayMongo. Until then "Turn auto-renew back on" works. If both notices are missed, the shop is charged once more (owner accepted; refund by hand).
3. **PayMongo needs the owner's first name, last name and email** to create a customer. Only the shop owner's, never queue customers'. The privacy notice gets one line.

## Global Constraints
- Test keys live only in gitignored `.dev.vars`; live keys only as Worker secrets. Never commit or print a key.
- Card numbers never reach our Worker: the browser sends them to `https://api.paymongo.com` with the **public** key.
- `paymongo` is offered to everyone only with a **live** secret key (`sk_live_`). With a test key (`sk_test_`) it is offered to super-admins only, or everyone when `PAYMENT_TEST_EVERYONE=1` (local only). No key: "coming soon".
- Never change a subscription only in our database: a provider we can't reach (no key) refuses or throws.
- Webhook: verify `Paymongo-Signature` (HMAC-SHA256 of `t + "." + rawBody` with the `whsk_` secret; `te` in test mode, `li` in live) with a constant-time compare before reading anything. Unknown or unrelated events get 200 and are ignored.
- Amounts: our prices are pesos (`PRICES`), PayMongo wants centavos.
- No new costs, no new dependencies, plain English copy, no customer personal data.

## Review Focus
1. A webhook with a missing, malformed or wrong signature must change nothing (401).
2. The same invoice paid via the webhook and via the "checking" page's read must record one period.
3. "Cancel auto-renew" then "Turn auto-renew back on" before the invoice notice must leave the PayMongo subscription untouched.
4. A renewal paid at the old price after a plan change (invoice drafted before the change) keeps the old plan.
5. A test key on the live site must never let a non-admin pay.

---

### Task 1: Rules for PayMongo (pure)
**Files:** Modify `src/billing/rules.ts`; Test `test/billing-rules.test.ts`
- `billingProvider(setting, testEveryone, superadmin, paymongoKey?: string)`: `"paymongo"` when setting is `paymongo` and the key starts `sk_live_` (everyone) or `sk_test_` (admins / test-everyone); else null.
- `Subscription.next?: { plan, cycle } | null`.
- `BillingEvent` gains `{ id, type: "renewal.upcoming", subRef }`; `nextStatus` leaves the status for it.
- `planForRenewal(sub, amountPhp): { plan, cycle }`: `sub.next` when `amountPhp === PRICES[next.plan][next.cycle]`, else the sub's own.
Tests: provider gating (live key everyone, test key admins only, test-everyone, no key), planForRenewal (matching price switches, old price keeps).

### Task 2: PayMongo client and webhook parsing
**Files:** Create `src/billing/paymongo.ts`; Test `test/paymongo.test.ts`
- `verifySignature(header, raw, secret, live): Promise<boolean>`.
- `toBillingEvent(payload): BillingEvent | null`: `subscription.invoice.paid` → `payment.paid` (paymentId = invoice id, amount centavos/100, paidAt), `.payment_failed` and `subscription.past_due` → `payment.failed`, `subscription.unpaid` → `subscription.ended`, `subscription.updated` with status cancelled → `subscription.canceled`, `.invoice.created/.finalized` → `renewal.upcoming`; anything else null.
- `splitName(name, email)`, `toCentavos(php)`.
- HTTP: `createSubscription`, `checkoutInfo` (payment intent id + client key, invoice paid or not, last error), `changePlan`, `cancelNow`, plan and customer ids cached in D1 table `billing_ref` (migration 0008, which also adds `next_plan`, `next_cycle`).
Tests: signature (good te, bad, li in live, missing/garbled header), each event mapping, unknown types, name split.

### Task 3: Wire it in
**Files:** `src/billing/events.ts`, `src/billing/store.ts`, `src/billing-api.ts`, `src/index.ts`, `src/app-api.ts`, `src/env.d.ts`, `src/pages/checkout-paymongo.html`, `src/pages/billing-done.html`, `src/pages/app.html`, `src/pages/privacy.html`, `.dev.vars.example`
- `providerApi(env, provider)`; paymongo's `cancel(ref, atPeriodEnd)` is a no-op when `atPeriodEnd`, else cancels now.
- `applyBillingEvent`: renewal uses `planForRenewal` (and clears `next`); `renewal.upcoming` cancels at PayMongo a sub marked to cancel.
- Checkout: new/upgrade → PayMongo subscription + `/app/billing/pay/<id>`; a plan change on a PayMongo subscription asks to confirm, then changes the plan (no payment); resume calls off a coming change.
- `/api/billing/webhook/paymongo` (public, signature-checked). `/api/app/billing/status` reads a pending PayMongo subscription so it works without a webhook.
Smoke: webhook refuses bad signatures; a signed paid invoice for a seeded PayMongo subscription adds one period even when sent twice; cancel → upcoming notice → canceled.

### Task 4: Real test-mode check (blocked until PayMongo enables Subscriptions)
- `scripts/paymongo-webhook.ts <public url>` registers the webhook and prints where to put its secret.
- Card 4343434343434345 pays; 4120000000000007 needs 3DS; 5234000000000106 fails; `test_cycle` renews; Maya pays.
