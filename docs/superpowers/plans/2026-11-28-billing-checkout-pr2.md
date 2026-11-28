# Checkout with auto-renew, simulated provider (PR 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An owner can pick Pro or Max, monthly or yearly, pay through a provider's checkout, and the plan renews by itself until they cancel; built and tested end to end with a **simulated** provider (in-app test checkout + admin "time machine").

**Architecture:** New D1 tables `billing_subscription` and `billing_event` (migration 0007). Pure rules in `src/billing/rules.ts` decide what a payment buys, how a subscription's status moves, and what a plan change means. `src/billing/events.ts` applies normalized provider events (stored once by id) to subscriptions and `plan_period` rows. `src/billing/provider.ts` picks the provider; `src/billing/simulated.ts` is the only provider in this PR (PayMongo is PR 3). Owner API + pages in `src/billing-api.ts`; Billing tab in `app.html`; admin time machine in `/admin`.

**Tech Stack:** Cloudflare Workers, D1, TypeScript run by Node 24 (`node --test`), plain HTML pages.

**Spec:** `docs/superpowers/specs/2026-11-28-plan-periods-design.md` (sections "Rules" 1–7, "Data", "Banners", "How a shop pays", "Providers", "Admin screen → Simulation controls"). Builds on PR 1 (`docs/superpowers/plans/2026-11-28-plan-periods-pr1.md`, branch `feat/plan-periods`, PR #51): this branch `feat/billing-checkout` is cut from it and its PR targets `feat/plan-periods`.

## Global Constraints
- No real money moves in this PR. Simulated payments are written with `method 'simulated'` and never count in the admin's money totals.
- `PAYMENT_PROVIDER` Worker variable: `simulated` | `paymongo` | unset. Unset (the live site today) → owners see "Paid plans are coming soon" exactly as now. `paymongo` → treated as unset until PR 3.
- With `simulated`: everyone may use it only when the request host is `127.0.0.1` or `localhost`; on any other host only super-admins (`SUPERADMIN_EMAILS`). Nobody else can get free Pro on the live site.
- Rule 1: a period is created only from a `payment.paid` event (or by an admin). The return page `/app/billing/done` never grants anything.
- Rule 2/5: a renewal continues the schedule; an upgrade starts now; a downgrade (or a same-plan renewal for a shop with no subscription) starts when the current paid time ends.
- Every event is stored once by `(provider, event id)` before it's applied; a repeated event changes nothing. A payment id is recorded once (existing unique index on `plan_period (method, reference)`).
- Never delete periods. The time machine may move the end of **simulated** periods only (`method = 'simulated'`), never manual, comp or real ones.
- Only the shop's owner (or a super-admin) can see billing, start checkout, cancel or resume. Staff never see prices or billing.
- No card or personal payment data is stored (simulated has none; PayMongo never sends card numbers).
- Copy in plain English. Banner copy from the spec: auto-renew on → no banner; auto-renew off → "Your Pro plan ends on Dec 5. Turn auto-renew back on to keep it."; failed renewal in grace → "We couldn't charge your card for Pro. Update it by Dec 12, or extra counters pause."
- Run `npm test`, `npm run check`, `npm run smoke` (needs `npm run dev` with `PAYMENT_PROVIDER=simulated` and `SUPERADMIN_EMAILS=smoke-admin@aqona.test`). Never `--no-verify`. Don't commit `CLAUDE.md`.

## Review Focus
1. **Paying twice for the same checkout** (double tap, back button, replayed event): the second attempt must not add a second period. Smoke: simulate "paid" twice on one subscription → second is 409 and the shop has one simulated period for it.
2. **Upgrade while a lower plan still has time:** Max must start now (not after Pro ends) and the Pro subscription must be cancelled at once (no double charging). Unit test on `periodForPayment` + smoke.
3. **Downgrade or yearly→monthly:** the current plan stays until its end date; the new subscription starts then; the old one is set to end, not cancelled now. Unit test on `changeKind` + smoke.
4. **Live site safety:** with `PAYMENT_PROVIDER=simulated` on a non-local host, a non-admin owner gets "coming soon" and the checkout/simulate APIs refuse. Unit test on `billingProvider`.
5. **Staff and other shops:** staff or another shop's owner calling any billing API get 403; non-admins calling the time machine get 404. Smoke.

---

### Task 1: Billing rules (pure)

**Files:**
- Create: `src/billing/rules.ts`
- Test: `test/billing-rules.test.ts`

**Interfaces:**
- Consumes: `PlanPeriod`, `PlanState`, `PaidPlan`, `planState`, `nextPeriod`, `addCycle`, `GRACE_MS` (`src/plan-state.ts`).
- Produces:
  ```ts
  export type Provider = "simulated" | "paymongo";
  export type SubStatus = "pending" | "active" | "past_due" | "canceled" | "ended";
  export interface Subscription { id: string; workspaceId: string; provider: Provider; providerRef: string; plan: PaidPlan; cycle: "month" | "year"; status: SubStatus; cancelAtPeriodEnd: boolean; startsAt: number; createdAt: number }
  export type BillingEvent =
    | { id: string; type: "payment.paid"; subRef: string; paymentId: string; amountPhp: number; paidAt: number }
    | { id: string; type: "payment.failed"; subRef: string }
    | { id: string; type: "subscription.activated" | "subscription.canceled" | "subscription.ended"; subRef: string };
  export function periodForPayment(periods: readonly (PlanPeriod & { subscriptionId?: string | null })[], sub: Subscription, paidAt: number): { startsAt: number; endsAt: number };
  export function nextStatus(status: SubStatus, type: BillingEvent["type"]): SubStatus;
  export function currentSubscription(subs: readonly Subscription[], now: number): Subscription | null;
  export function scheduledSubscription(subs: readonly Subscription[], now: number): Subscription | null;
  export type ChangeKind = "new" | "upgrade" | "schedule" | "resume" | "same";
  export function changeKind(state: PlanState, current: Subscription | null, plan: PaidPlan, cycle: "month" | "year"): ChangeKind;
  export function billingProvider(setting: string | undefined, hostname: string, superadmin: boolean): Provider | null;
  ```

Rules:
- `periodForPayment`:
  - The sub already has live periods (`subscriptionId === sub.id`, not voided) → renewal: `last` = their latest end; `startsAt = paidAt < last + GRACE_MS ? last : paidAt`.
  - First payment and `rank(sub.plan) > rank(planState(periods, paidAt).plan)` while that state isn't `free` → upgrade: `startsAt = paidAt`.
  - Otherwise `nextPeriod(periods, sub.cycle, Math.max(paidAt, sub.startsAt)).startsAt`.
  - `endsAt = addCycle(startsAt, sub.cycle)`.
- `nextStatus`: `payment.paid` → `active`, except `canceled`/`ended` stay; `payment.failed`: `active` → `past_due`, others unchanged; `subscription.activated`: `pending` → `active`, others unchanged; `subscription.canceled` → `canceled`; `subscription.ended` → `ended`.
- `currentSubscription`: newest `createdAt` among status `active`/`past_due` with `startsAt <= now`; else null. `scheduledSubscription`: newest `active` with `startsAt > now`.
- `changeKind(state, current, plan, cycle)`:
  - `state.status === "free"` or `"grace"` → `"new"` (pays now; in grace `periodForPayment` continues the schedule, an upgrade starts now).
  - `rank(plan) > rank(state.plan)` → `"upgrade"`.
  - `current && current.plan === plan && current.cycle === cycle`: `cancelAtPeriodEnd` → `"resume"`, else `"same"`.
  - everything else (lower plan, other cycle, or the same plan without a subscription, e.g. free time or a manual payment) → `"schedule"` (starts at `state.endsAt`).
- `billingProvider(setting, hostname, superadmin)`: `setting === "simulated"` → `"simulated"` if `hostname` is `127.0.0.1` or `localhost`, or `superadmin`; else null. Anything else → null (PayMongo comes in PR 3).

- [ ] **Step 1: Write the failing tests** in `test/billing-rules.test.ts` (helpers: `sub(extra)` building an active Pro monthly simulated sub; `per(plan, startIso, endIso, subId?)`):
  - "renewal continues the subscription's own schedule" → sub has period Nov 1–Dec 1, paid Nov 30 → starts Dec 1; paid Dec 5 (grace) → Dec 1; paid Dec 9 → Dec 9.
  - "first payment for a new shop starts now" → no periods, paid t → `{ startsAt: t, endsAt: addCycle(t, "month") }`.
  - "upgrade starts now even with Pro time left" → Pro period (other sub) Nov 1–Dec 1, Max sub first payment Nov 20 → starts Nov 20.
  - "same plan bought during grace keeps the schedule" → Pro ended Dec 1 (other sub), new Pro sub paid Dec 4 → starts Dec 1.
  - "scheduled subscription starts at its start date" → Max period to Dec 1, Pro sub `startsAt` Dec 1 paid Nov 25 → starts Dec 1.
  - "status moves" → table of `nextStatus` cases above (8 assertions, incl. `canceled` + paid stays `canceled`, `pending` + failed stays `pending`).
  - "current and scheduled subscriptions" → active started, past_due newer started, active future, canceled → current = the past_due one; scheduled = the future one; none → null.
  - "plan change kinds" → free → new; Pro active + Max → upgrade; Max active + Pro → schedule; Pro monthly active + Pro yearly → schedule; Pro monthly with `cancelAtPeriodEnd` + Pro monthly → resume; same without cancel → same; Pro grace (past_due sub, same plan) + Pro → new; Max grace + Pro → new; Pro comp (no sub) + Pro monthly → schedule.
  - "simulated payments only locally or for admins" → `("simulated","127.0.0.1",false)` simulated; `("simulated","localhost",false)` simulated; `("simulated","aqona.tagoonjulynard.workers.dev",false)` null; same host with `true` simulated; `(undefined,"localhost",true)` null; `("paymongo","localhost",true)` null.
- [ ] **Step 2: Run** `node --test test/billing-rules.test.ts` → FAIL (module not found).
- [ ] **Step 3: Implement `src/billing/rules.ts`.**
- [ ] **Step 4: Run** → pass; `npm run check` clean.
- [ ] **Step 5: Commit** `feat(billing): rules for subscriptions, payments and plan changes`

---

### Task 2: Banners and chip know about auto-renew

**Files:**
- Modify: `src/over-limit.ts` (`planBanner`, `planChip`)
- Modify: `test/over-limit.test.ts`

**Interfaces:**
- Produces: `planBanner(s: PlanState, pausedCount: number, renew?: { autoRenew: boolean; pastDue: boolean; hasSubscription: boolean }): string | null`; `planChip(s: PlanState, renew?: same): string`. Omitted `renew` = PR 1 behaviour (existing tests keep passing).

Rules (when `renew` is given):
- active + `autoRenew` → banner `null`, chip `${L} plan` (even within 7 days).
- active + renewSoon + `hasSubscription` + not autoRenew → `Your ${L} plan ends on ${d}. Turn auto-renew back on to keep it.`
- grace + `pastDue` → `We couldn't charge your card for ${L}. Update it by ${g}, or extra counters pause.`
- otherwise as PR 1.

- [ ] **Step 1: Add failing tests** "auto-renew on: no banner, plain chip", "auto-renew off: turn it back on", "failed renewal in grace" with the exact strings above (Pro ending Dec 5, grace until Dec 12).
- [ ] **Step 2: Run** `node --test test/over-limit.test.ts` → the 3 new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → all pass; `npm run check` clean.
- [ ] **Step 5: Commit** `feat(billing): banners for auto-renew and failed renewals`

---

### Task 3: Billing engine — tables, store, events, simulated provider

**Files:**
- Create: `migrations/0007_billing.sql`, `src/billing/store.ts`, `src/billing/events.ts`, `src/billing/simulated.ts`
- Modify: `src/periods.ts` (`NewPeriod.subscriptionId?: string | null`, written by `insertPeriod`; `PeriodRow` already reads it)
- Modify: `src/env.d.ts` (both `Env` blocks: `PAYMENT_PROVIDER?: string`), `.dev.vars.example` (`PAYMENT_PROVIDER=simulated`)

Migration (exact):
```sql
-- One row per auto-renew agreement with a payment provider (PayMongo, or the simulated test provider).
create table "billing_subscription" (
  "id" text not null primary key,
  "workspace_id" text not null references "organization" ("id") on delete cascade,
  "provider" text not null check ("provider" in ('paymongo', 'simulated')),
  "provider_ref" text not null,
  "plan" text not null check ("plan" in ('pro', 'max')),
  "cycle" text not null check ("cycle" in ('month', 'year')),
  "status" text not null check ("status" in ('pending', 'active', 'past_due', 'canceled', 'ended')),
  "cancel_at_period_end" integer not null default 0,
  "starts_at" integer not null,
  "created_by" text not null,
  "created_at" integer not null,
  "updated_at" integer not null
);
create unique index "billing_subscription_ref_idx" on "billing_subscription" ("provider", "provider_ref");
create index "billing_subscription_ws_idx" on "billing_subscription" ("workspace_id");
-- Every event a provider sends, stored once by its id before it's handled (repeats are ignored).
create table "billing_event" (
  "provider" text not null,
  "id" text not null,
  "type" text not null,
  "received_at" integer not null,
  "raw" text not null,
  primary key ("provider", "id")
);
```

**Interfaces:**
- Consumes: Task 1 types and rules; `periodsOf`, `insertPeriod` (`src/periods.ts`); `PRICES`.
- Produces:
  ```ts
  // store.ts
  export async function subscriptionsOf(db: D1Database, workspaceId: string): Promise<Subscription[]>;
  export async function subscriptionById(db: D1Database, id: string): Promise<Subscription | null>;
  export async function subscriptionByRef(db: D1Database, provider: Provider, ref: string): Promise<Subscription | null>;
  export async function insertSubscription(db: D1Database, s: Omit<Subscription, "createdAt">, createdBy: string, now?: number): Promise<void>;
  export async function setSubscription(db: D1Database, id: string, patch: Partial<Pick<Subscription, "status" | "cancelAtPeriodEnd">>, now?: number): Promise<void>;
  export async function recordEvent(db: D1Database, provider: Provider, ev: BillingEvent, now?: number): Promise<boolean>; // false = seen before
  export async function moveSimulatedEnd(db: D1Database, subscriptionId: string, endsAt: number): Promise<number>; // rows changed; only method='simulated', keeps ends_at > starts_at
  // events.ts
  export async function applyBillingEvent(env: Env, provider: Provider, ev: BillingEvent, now?: number): Promise<"applied" | "duplicate" | "unknown">;
  // simulated.ts
  export const simulated: { checkoutUrl(subId: string): string; cancel(ref: string, atPeriodEnd: boolean): Promise<void>; resume(ref: string): Promise<void>; newRef(): string; paidEvent(sub: Subscription, now: number): BillingEvent; event(type: BillingEvent["type"], sub: Subscription): BillingEvent };
  ```

Rules (`applyBillingEvent`):
1. `recordEvent` first; seen before → `"duplicate"`, nothing else.
2. `subscriptionByRef` → missing → `"unknown"` (log `billing: unknown subscription <provider> <ref>`).
3. `payment.paid`: dates from `periodForPayment(periodsOf(ws), sub, ev.paidAt)`; `insertPeriod` with `plan/cycle` of the sub, `amountPhp`, `method = provider`, `reference = ev.paymentId`, `subscriptionId = sub.id`, `recordedBy = provider`, note null. A duplicate payment id is ignored. If this was the sub's **first** period: every other sub of the shop with status `pending`, `active` or `past_due` and `startsAt <= paidAt` → provider `cancel(ref, false)` + status `canceled` (an upgrade or re-payment replaces it).
4. `subscription.activated` (future-start sub confirmed): every other sub with status `active`/`past_due` and `startsAt <= now` → provider `cancel(ref, true)` + `cancelAtPeriodEnd = true` (the downgrade's "cancel and create with a future date").
5. Status = `nextStatus(sub.status, ev.type)`; `subscription.canceled` also sets `cancelAtPeriodEnd` false.

Simulated provider: `newRef()` = `"sim_" + 24 hex`; `checkoutUrl(id)` = `/app/billing/checkout/<id>`; `cancel`/`resume` do nothing (our own row is the truth); `paidEvent` = `{ id: "simevt_"+uuid, type: "payment.paid", subRef, paymentId: "simpay_"+uuid, amountPhp: PRICES[plan][cycle], paidAt: now }`; `event(type, sub)` = same id style without payment fields.

Builder's call (ledger it): the simulated provider has **no public webhook URL**; its events are created inside the Worker (test checkout, admin time machine) and passed straight to `applyBillingEvent`. A public `/api/billing/webhook/<provider>` route arrives with PayMongo in PR 3, with signature checks. Nothing forgeable exists in this PR.

- [ ] **Step 1: Write the failing test** `test/billing-sim.test.ts`: "simulated ids and amounts" → `simulated.newRef()` matches `/^sim_[a-f0-9]{24}$/`; `paidEvent` of a Max yearly sub has `amountPhp 9990`, `type "payment.paid"`, distinct `id` and `paymentId` on two calls; `checkoutUrl("abc")` is `/app/billing/checkout/abc`. Run → FAIL.
- [ ] **Step 2: Implement** the migration, store, events, simulated provider, `NewPeriod.subscriptionId`, env typing, `.dev.vars.example`.
- [ ] **Step 3: Verify.** `node --test test/billing-sim.test.ts` pass; `npm test`; `npm run check`; `npm run db:migrate:local` applies `0007_billing.sql`.
- [ ] **Step 4: Commit** `feat(billing): subscriptions, events and the simulated provider`

---

### Task 4: Owner billing API and pages

**Files:**
- Create: `src/billing-api.ts`, `src/pages/checkout-sim.html`, `src/pages/billing-done.html`
- Modify: `src/index.ts` (routes `/app/billing/checkout/<id>`, `/app/billing/done`, `/api/app/billing*` → `billing-api.ts`, after the session is read; GET pages redirect to `/login?next=…` when signed out)
- Modify: `src/app-api.ts` (`/api/app/me`: per owned workspace `billing.autoRenew`, `billing.pastDue`, `billing.hasSubscription`, `canPay`; `banner`/`chip` get the `renew` argument)
- Modify: `scripts/smoke.ts` (section "billing: test checkout and auto-renew")

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces (all JSON, owner of the workspace or super-admin only, else 403 `{ error: "Only the owner can manage billing." }`; `provider` null → 409 `{ error: "Paid plans are coming soon." }` on writes):
  - `GET /api/app/billing?workspaceId=` → `{ provider, state, current: Subscription|null, scheduled: Subscription|null, payments: PeriodRow[] (non-voided, newest first), prices: PRICES, chip, banner }`
  - `POST /api/app/billing/checkout {workspaceId, plan, cycle}` → `changeKind`: `"same"` → 409 `"You're already on this plan."`; `"resume"` → 409 `"Turn auto-renew back on instead."`; else insert a `pending` sub (`startsAt` = now, or `state.endsAt` for `"schedule"`), `createdBy` = session email → `{ url: simulated.checkoutUrl(id) }`. Invalid plan/cycle → 400.
  - `POST /api/app/billing/cancel {workspaceId}` → current sub `cancelAtPeriodEnd = true` (provider `cancel(ref, true)`); none → 409 `"There's no auto-renew to cancel."`.
  - `POST /api/app/billing/resume {workspaceId}` → current sub with `cancelAtPeriodEnd` → false (provider `resume`); none → 409.
  - `POST /api/app/billing/simulate {subscriptionId, outcome: "paid"|"declined"|"cancel"}` → only provider `simulated` and sub `pending`, else 409 `"This checkout is already finished."`:
    - `paid`: `startsAt > now + 60_000` → `subscription.activated` event, else `simulated.paidEvent`; → `{ ok: true, next: "/app/billing/done?sub=<id>" }`.
    - `declined` → `payment.failed` (stays pending) → `{ ok: false, error: "Card declined (test). Try again or cancel." }`.
    - `cancel` → `subscription.canceled` → `{ ok: true, next: "/app?shop=<ws>#billing" }`.
  - `GET /api/app/billing/status?sub=<id>` → `{ status, plan }` (owner of its shop).
- Pages:
  - `/app/billing/checkout/<id>` (owner, simulated, pending; else a plain message page): shop name, plan, cycle, amount (`PRICES`), "Starts on <date>" when future, a yellow band **"Test payment. No real money is taken."**, buttons **Pay ₱299 (test)**, **Card declined (test)**, **Cancel**. Uses the `app.html` look.
  - `/app/billing/done?sub=<id>`: "Checking your payment…", polls `/api/app/billing/status` every 2 s for up to 30 s; when not `pending` → "You're on Pro. Auto-renew is on." (or "Your change to Pro starts on <date>.") + **Back to your shop** (`/app#billing`); after 30 s → "Still checking. Your plan updates as soon as the payment comes through." It never changes anything itself.

- [ ] **Step 1: Write the smoke section first** (owner A's shop `WS`, Free; dev runs with `PAYMENT_PROVIDER=simulated`):
  - `GET billing` → `provider "simulated"`, `state.plan "free"`.
  - B (staff or other owner) → 403 on `GET billing`, `checkout`, `cancel`.
  - checkout Pro month → `url` `/app/billing/checkout/<id>`; checkout page 200 and contains `Test payment. No real money is taken.`
  - simulate `declined` → `ok false`; `/me` plan still `free`.
  - simulate `paid` → `next` done page; `/me` plan `pro`, `billing.autoRenew true`, `banner null`; done page 200.
  - simulate `paid` again on the same sub → 409; `GET billing` `payments` has exactly one simulated period for that sub (Review Focus 1).
  - checkout Pro month again → 409 `"You're already on this plan."`.
  - cancel → `current.cancelAtPeriodEnd true`; resume → false.
  - checkout Max month → pay → `/me` plan `max`; `GET billing` `current.plan "max"`; the Pro sub is `canceled`; the newest Max period starts within 60 s of now (Review Focus 2).
  - checkout Pro month (downgrade) → `startsAt` equals `state.endsAt`; pay → `scheduled.plan "pro"`; `current` (Max) `cancelAtPeriodEnd true`; `/me` plan still `max` (Review Focus 3).
  - Run → FAIL (routes missing).
- [ ] **Step 2: Implement** `billing-api.ts`, the two pages, the routes, the `/me` fields.
- [ ] **Step 3: Verify.** `npm test`, `npm run check`; dev with `PAYMENT_PROVIDER=simulated`; `npm run smoke` ALL PASSED.
- [ ] **Step 4: Commit** `feat(billing): test checkout, auto-renew, cancel and plan changes`

---

### Task 5: Billing tab and upgrade buttons

**Files:**
- Modify: `src/pages/app.html` (new `#billing` tab; account menu link "Billing" for owners; banner buttons and plan chip go to `#billing` when `canPay`)
- Modify: `src/pages/staff.html` (upgrade modal **Upgrade** button: `canPay` → `/app?shop=<ws>&plan=<pro|max>#billing`, else the "coming soon" note as now; "Your plan" tab foot: `canPay` → link **Manage billing**)

Billing tab (owner of the selected shop; `GET /api/app/billing`):
- No provider → card: "Paid plans are coming soon. Message Aqona if you want Pro now." (as today's note).
- Status card: plan + state in words:
  - active + auto-renew: "Pro · renews on Dec 5 (₱299 a month)".
  - active, auto-renew off: "Pro · ends on Dec 5. Auto-renew is off."
  - past_due/grace: the banner text.
  - free time: "Free Pro time until Dec 5."
  - scheduled: "Changes to Pro (monthly) on Dec 5."
  - Free: "You're on Free."
  - Simulated subs show "Test card" as the payment method.
- Buttons: **Cancel auto-renew** (confirm: "Turn off auto-renew? You keep Pro until Dec 5.") / **Turn auto-renew back on** / **Pay now** (past_due: checkout same plan/cycle).
- Plan picker: Pro / Max × Monthly / Yearly with prices from `prices`, the current one marked "Current plan"; **Continue to payment** → `POST checkout` → `location = url`; errors shown inline. `?plan=` preselects.
- Payments list: date, plan, cycle, amount, "Test payment" / "Outside payment" / "Free time".
- Reuse existing classes (`.card`, `.sec`, `.btn`, `.plancard` look from onboarding). Phone width 390 px works.

- [ ] **Step 1: Make the changes.**
- [ ] **Step 2: Verify by eye**: screenshots (CDP script) of `/app#billing` for Free, Pro auto-renew, Pro auto-renew off, scheduled downgrade, at 1280 and 390 px; the checkout page and done page at 390 px; the staff upgrade modal Upgrade button landing on Billing.
- [ ] **Step 3:** `npm test`, `npm run check`, `npm run smoke` → pass (smoke: add "dashboard has a billing tab" `(await site("/app", cookieA)).text()` includes `id="tab-billing"`).
- [ ] **Step 4: Commit** `feat(billing): Billing tab with plan picker, auto-renew and payments`

---

### Task 6: Admin time machine

**Files:**
- Modify: `src/admin-api.ts` (shop detail adds `subscriptions: Subscription[]`; `POST /api/admin/simulate {subscriptionId, action}`; `monthTotal`, `monthCount` and `payingShops` ignore `method 'simulated'`; payments list keeps them, labelled)
- Modify: `src/pages/admin.html` (shop detail: subscriptions table — provider, plan, cycle, status, auto-renew, starts; for simulated ones the four buttons below)
- Modify: `scripts/smoke.ts` (admin section)

Actions (simulated subs only, else 409 `"Only test subscriptions can be time-travelled."`; unknown sub → 404):
- `renew-paid` → `simulated.paidEvent(sub, now)`.
- `renew-failed` → `payment.failed`, then `moveSimulatedEnd(sub.id, now)` (the shop enters grace now).
- `end` → `subscription.ended`, then `moveSimulatedEnd(sub.id, now)`.
- `skip-grace` → `moveSimulatedEnd(sub.id, now - GRACE_MS - 1)` (the shop is past grace now).
- Response `{ ok: true, state }` (the shop's new `planState`).

- [ ] **Step 1: Smoke first** (after Task 4's section; A on Max with a scheduled Pro):
  - owner A → `POST /api/admin/simulate` 404.
  - admin `renew-failed` on the Max sub → A's `/me` `billing.status "grace"`, `billing.pastDue true`, banner starts `"We couldn't charge your card for Max."`.
  - admin `renew-paid` on it → `status "active"`.
  - admin `end` → grace; `skip-grace` → `/me` plan as the scheduled Pro allows, or `free` with paused counters when nothing else covers now.
  - admin overview `monthTotal` unchanged by all simulated payments (read before Task 4's section, compare after).
  - time machine on a manual period's shop with no simulated sub → 409.
  - Run → FAIL.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Verify.** `npm test`, `npm run check`, `npm run smoke` ALL PASSED; screenshot the admin shop detail with subscriptions at 1280 px.
- [ ] **Step 4: Commit** `feat(admin): time machine for test subscriptions`

---

### Task 7: Docs and PR
- [ ] **Step 1:** Local `CLAUDE.md` (not committed): PR 2 paragraph (tables, simulated provider, `PAYMENT_PROVIDER`, no public webhook until PR 3).
- [ ] **Step 2:** Final `npm test`, `npm run check`, `npm run smoke` on a fresh dev server; record counts.
- [ ] **Step 3:** Push `feat/billing-checkout`; open the PR **against `feat/plan-periods`** with `~/.claude/templates/pr-template.md` (normal / edge / negative test rows: pay Pro; pay twice; upgrade; downgrade; cancel/resume; failed renewal → grace; staff 403; live-site gating). Note: needs migration 0007; `PAYMENT_PROVIDER` stays unset on the live site, so nothing changes for shops until it's set. **Do not merge or deploy.**
