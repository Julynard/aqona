# Paid plans: plan periods, grace, downgrade and admin screen (design)

Date: 2026-11-28. Backlog items B1 (plan end dates), B2 (downgrade rules), B3 (admin screen).
Rules agreed with the owner in conversation; they follow the VibeTeams subscription rules
(`~/repos/vibeteams-web/docs/SUBSCRIPTIONS.md`), adapted to Aqona. Only the rules are reused, never code
(that repo is a work repo; Aqona's repo is public).

## Intent
Aqona has to start earning money before any other spending (no domain, no paid services yet). Today a shop's
plan is one field (`organization.plan`) that only a super-admin can flip, with no end date, no payment record
and no consequence when a paid shop stops paying. This work makes paid time real: a shop pays for a month or a
year, gets reminded before it ends, keeps working for a 7-day grace period, then drops to Free limits until it
pays again. Shops pay by **card or Maya with auto-renew**, through PayMongo's Subscriptions API (owner,
2026-11-28: no GCash). PayMongo can't go live until the owner's business papers are done, so it is built now
behind a **payment provider** switch, with a **simulated provider** that acts out PayMongo's events end to end.
The owner (Aqona's super-admin) can also record a payment by hand or give free time from a new admin screen.

## Goals
- Paid time is stored as **plan periods**: one row per payment (or free gift), with start, end, plan, amount,
  method and reference.
- **Checkout with auto-renew:** the owner picks Pro or Max, monthly or yearly, pays by card or Maya, and the
  plan renews by itself each month or year until they cancel.
- **Provider switch:** `simulated` (local dev, and a live test switch for super-admins only) or `paymongo`
  (when its keys are set). With neither available, owners still see "Paid plans are coming soon".
- A shop's plan is **worked out live** from its periods on every request that needs it (approach 1 below).
- **Grace:** 7 days after the last paid period ends, the shop keeps its paid plan, with warning banners.
- **After grace:** the shop is on Free limits. Extra counters pause, extra staff can't open counters, branding,
  reports and the activity log switch off. Nothing is deleted; paying again turns everything back on at once.
- **Reminders:** banners for the owner from 7 days before the end date, during grace, and after (no email yet).
- **Admin screen** (super-admins only): all shops with their plan state, record a payment, give free time,
  void a mistaken record, and a list of payments with this month's total.
- The old in-shop "change plan" menu for super-admins goes away (the admin screen replaces it).

## Non-goals
- GCash, bank transfer or any one-time payment by the shop (owner: card or Maya auto-renew only). The
  admin can still record an outside payment by hand.
- Going live with PayMongo (needs the owner's PayMongo account set up with business papers). The PayMongo
  adapter is built and tested against PayMongo **test mode**, then switched on later with keys.
- Refunds or proration. Upgrades mid-period are not prorated.
- Email reminders or receipts (no email sending yet). Official BIR receipts are the owner's paperwork (B6).
- Ticket counts per shop on the admin screen (would need a call to every queue object). D1 numbers only.
- Enforcing Free's 300 tickets a day (it stays a soft number, as now).

## Anti-goals
- Never delete a shop's counters, staff, branding, logo, reports or log because a plan ended.
- Never break a customer's ticket that is already in the queue when a counter pauses.
- Never let a plan state drift from the payment records (no nightly job that flips a field).
- Never collect customer personal data; payment references are about the shop owner's payment to Aqona only.

## Constraints
- Cloudflare free plan: keep extra requests and D1 reads small. One extra D1 read per request that needs the
  plan is fine; most of those requests already read the shop.
- Workers run in UTC; dates shown to owners and month lengths use the shop's time zone or Asia/Manila
  (`src/reset-time.ts` has the time-zone math).
- Plan limits stay in `src/plans.ts` (`limitsFor`). Prices stay in `PRICES`.
- Accounts data lives in D1 (migrations in `migrations/`, next is `0006_...`).
- Repo is public: no personal payment details (GCash number) committed to code; config goes in a Worker
  variable or secret.

## Approaches considered
1. **Periods table, plan worked out live (chosen by the owner).** Each request that needs the plan reads the
   shop's periods and computes active / grace / free. No daily job, can't drift, full payment history for the
   admin screen, PayMongo only inserts rows later. Cost: one small D1 read where the plan is needed.
2. **Nightly job flips `organization.plan`** (the VibeTeams way, Cloudflare Cron Trigger). Simple field to read,
   but a failed or late job leaves shops paid for free, plan and payments can drift, and payments still need
   their own table.
3. **One `paid_until` column on the shop.** Smallest change, but no payment history (the admin screen can't
   show who paid what), each renewal overwrites the last, and PayMongo would need a history table anyway.

## Rules (agreed with the owner)
1. **Pay first, then the time starts.** A period is created only when the provider says a payment succeeded
   (or the admin records one by hand). Redirects back from checkout never create a period.
2. **Renewal keeps the schedule.** A renewal recorded before or during grace starts at the end of the previous
   period, not on the payment day. A payment after grace has ended starts on the payment day.
3. **7-day grace.** After the last period ends, the shop keeps that period's plan for 7 days, with banners.
   This covers a failed renewal charge: PayMongo retries; a payment during grace keeps the schedule.
3b. **Cancel auto-renew** keeps the plan until the paid time ends (no refund); then grace and Free as usual.
   The owner can turn auto-renew back on before the end.
4. **No paid time left:** the shop has Free limits until it pays again (Free never expires; it is not a trial).
5. **Upgrade starts now; downgrade starts when the current paid time ends.** When periods overlap, the highest
   plan covering the moment wins. Upgrade: a new subscription starts now and the old one is cancelled. Downgrade:
   the old subscription is set to end at its period end and a new one is scheduled to start then (VibeTeams'
   "cancel and create with a future date").
6. **Free time for pilots** is a ₱0 period with method `comp`. It starts after any paid time the shop already
   has, and when it ends it gets the same 7-day grace and banners ("Your free Pro time ends on…").
7. **Reminders** start 7 days before the end date.

## Data
New D1 table (migration `0006_plan_period.sql`):

| column | meaning |
|---|---|
| `id` | text primary key |
| `workspace_id` | the shop (`organization.id`). No foreign key: payment records are kept for bookkeeping when the owner deletes their account (owner, 2026-11-28) |
| `plan` | `pro` or `max` |
| `cycle` | `month`, `year` or `custom` (comp time of any length) |
| `starts_at`, `ends_at` | ms since epoch, UTC. `ends_at` exclusive |
| `amount_php` | whole pesos paid (0 for comp) |
| `method` | `paymongo`, `simulated`, `manual` (admin-recorded outside payment), `comp` |
| `subscription_id` | our `billing_subscription.id` when the period came from a subscription, else null |
| `reference` | the provider's payment ID (unique per provider: the same payment is never recorded twice), or a
  reference typed by the admin |
| `note` | free text, optional |
| `recorded_by` | the super-admin's email |
| `created_at` | ms |
| `voided_at`, `voided_by` | set when a record was a mistake; voided rows are ignored but kept |

Index on `(workspace_id, ends_at)`; unique index on `(method, reference)` where `reference` is not null.

Second table, `billing_subscription` (one row per auto-renew agreement with the provider):

| column | meaning |
|---|---|
| `id` | text primary key |
| `workspace_id` | the shop |
| `provider` | `paymongo` or `simulated` |
| `provider_ref` | the provider's subscription ID (unique per provider) |
| `plan`, `cycle` | `pro`/`max`, `month`/`year` |
| `status` | `pending` (checkout started), `active`, `past_due` (a renewal failed), `canceled`, `ended` |
| `cancel_at_period_end` | 1 when the owner turned auto-renew off |
| `starts_at` | when it starts (future for a scheduled downgrade) |
| `created_by`, `created_at`, `updated_at` | who started checkout, timestamps |

Plus `billing_event` (provider event ID, type, received time, raw JSON): every incoming event is stored once by
its ID before it is handled, so repeated or out-of-order events are safe. The raw JSON holds no card numbers
(PayMongo never sends them).

`organization.plan` is no longer read for limits. The migration turns every shop whose `plan` is `pro` or
`max` today (one shop live: a Max test shop) into a `comp` period from the migration time for one year, note
"moved from the old plan field" (**builder's call**, see below). The column stays for now (Better Auth's schema
has it) and is no longer written.

## Plan state (pure, unit-tested)
A new pure module (e.g. `src/billing.ts`) with `planState(periods, now)` returning:
- `plan`: `free`, `pro` or `max` — the plan whose limits apply now.
- `status`: `free` (never paid or long ended), `active`, `grace`.
- `endsAt`: end of the paid time that covers now (the latest end among the chain of periods that apply).
- `graceEndsAt`: `endsAt + 7 days` when relevant.
- `renewSoon`: true from 7 days before `endsAt` while active.

And `nextPeriod(periods, plan, cycle, paidAt)` giving the default start and end for a new record (rule 2):
start = latest `ends_at` if `paidAt` is before that end + 7 days, else `paidAt`; end = start + 1 calendar month
or 1 year in Asia/Manila (Jan 31 + 1 month = Feb 28/29). The admin can change both before saving.

A helper reads a shop's non-voided periods and returns its state; every place that reads `organization.plan`
today uses it instead: the workspace list and limits (`src/app-api.ts`), counter creation, the team seat count,
branding, reports and the activity log (`brandingFor` in `src/branding.ts`), and the pages that show branding.

## What happens when grace ends (state `free` with more than Free allows)
These rules apply whenever a shop has more than its **current** plan allows (Free after a paid plan ends, and
also Pro after a Max downgrade).

- **Counters:** counters are ordered oldest first (`queue.created_at`). The first N (N = the plan's `queues`
  limit) keep working. The others are **paused**:
  - Customers opening the join page see "This counter is paused" and can't take a number; `/api/join` refuses.
  - Customers who already have a ticket keep their ticket page, and staff can still Notify, Done and remove
    them (anti-goal: never break a ticket already in the queue).
  - The staff counter page still works, with a banner: "Paused: no new customers can join. N still waiting."
    Owner sees a Renew button there; staff see "Ask the owner to renew."
  - The display screen and poster show the paused message instead of the join QR.
- **Staff:** the owner plus the oldest members up to the plan's `people` limit keep access. Newer members are
  **over the limit**: they can sign in but every counter page tells them their access is paused until the shop
  renews. The owner can remove people to free seats. Pending invites can't be accepted while there's no seat
  (already true today).
- **Branding, reports, activity log:** off as on Free today. Saved branding and logs are kept.
- Coming back to paid: everything works again on the next request.

## Banners (owner on the dashboard and counter pages; staff only on a paused counter)
- Auto-renew on: no banner. Shown quietly in Billing ("Renews on Dec 5").
- Auto-renew off (or free time), 7 days or less left: "Your Pro plan ends on Dec 5. Turn auto-renew back on to
  keep your 4 counters." + button.
- Renewal failed / grace: "We couldn't charge your card for Pro. Update it by Dec 12, or extra counters pause."
  + button.
- Over the limit after the plan ended: "You're on Free. 3 counters are paused." + Upgrade button.
- The plan chip in the top bar shows the real state (e.g. "Pro · ends Dec 5").

## How a shop pays
1. Owner taps **Upgrade** (or **Renew** / **Change plan**) → picks Pro or Max, monthly or yearly → **Continue to
   payment**.
2. The Worker creates the subscription with the provider and sends the owner to the provider's checkout page
   (card or Maya). Return address: `/app/billing/done`, which only shows "Checking your payment…" and then the
   real state; it never grants anything.
3. The provider sends events to `/api/billing/webhook/<provider>`. The Worker checks the signature, stores the
   event once, then: payment paid → add a plan period (dates per rule 2); renewal paid → next period;
   payment failed → subscription `past_due` (grace runs from the period end); subscription cancelled/ended →
   status updated. Each handler is idempotent.
4. **Billing** section in the owner's dashboard (Account area): current plan and state, next renewal date or
   end date, card/Maya on file as the provider describes it (e.g. "Visa ••42" if given), **Cancel auto-renew** /
   **Turn auto-renew back on**, **Change plan**, and the list of payments.

### Providers (`src/billing/` adapter interface)
- `createSubscription(shop, plan, cycle, returnUrl)` → checkout URL; `cancel(ref, atPeriodEnd)`;
  `resume(ref)`; `verifyWebhook(request)` → normalized events (`payment.paid`, `payment.failed`,
  `subscription.canceled`, `subscription.ended`) with the provider's event ID and payment ID.
- **`paymongo`:** PayMongo Subscriptions API (plans per plan/cycle, customer, subscription, payment intent for
  card or Maya) and PayMongo webhooks with their signature header. Secret key and webhook secret are Worker
  secrets. The builder must check PayMongo's current docs first (sources disagree on which methods
  Subscriptions supports; cards and Maya were listed on 2026-11-28).
- **`simulated`:** a checkout page inside Aqona ("Pay ₱299 (test)" / "Card declined (test)" / "Cancel") and a
  small super-admin "time machine" on `/admin` per shop: **Renew now (paid)**, **Renew now (failed)**,
  **End subscription**, which send the same normalized events through the same webhook handler, signed with a
  local secret. Grace and pausing can then be tested without waiting a month.
- Which provider is on: Worker variable `PAYMENT_PROVIDER` = `paymongo` | `simulated` | unset. On the live site
  `simulated` is only offered to super-admins (everyone else sees "coming soon"), so nobody gets free Pro.

## Admin screen (`/admin`, super-admins only)
- **Shops:** name, owner email, plan state (Free / Pro active / Pro grace / ...), ends on, counters (paused
  count), people, created date. Search by name or email. Newest first; filter "paid", "grace", "ending in 7 days".
- **Shop detail:** its subscription (provider, status, next renewal) and periods (newest first, voided ones
  struck out), and actions:
  - **Record outside payment:** plan, cycle, amount (prefilled from `PRICES`), method `manual`, reference, note;
    start/end prefilled by `nextPeriod`, editable.
  - **Simulation controls** (only when the shop's subscription is `simulated`): Renew now (paid / failed),
    End subscription.
  - **Give free time:** plan, length (days), note → a `comp` period.
  - **Void** a period (asks to confirm; keeps the row).
- **Payments:** all periods, newest first, with this month's total and count of paying shops.
- **Sign-ups:** new shops per day for the last 30 days (from `organization.createdAt`).
- Server checks `isSuperadmin` on every `/admin` request and API; everyone else gets 404 (don't reveal it exists).

## What's left to the builder
- Page layout and styles of `/admin` (reuse the app shell look from `src/pages/app.html`).
- Exact banner placement and copy polish (plain English, short).
- Whether the plan helper caches per request.
- Test split between `node --test` units (`planState`, `nextPeriod`, pause ordering) and `npm run smoke`
  (admin endpoints refuse non-admins, a paused counter refuses joins, renewal turns it back on).

## Builder's calls (owner can change)
- A paused counter keeps serving its waiting customers; only new joins stop.
- Over-limit rules use the current plan's limits (so a Max → Pro downgrade pauses counters over 5).
- Free time starts after existing paid time and gets the same grace and banners.
- Existing Max shop becomes a one-year `comp` period.
- Paused-counter order is oldest first; the owner can't pick which counters stay on (could come later).
- Over-limit staff are the newest members.
- `/admin` answers 404 to non-admins.
