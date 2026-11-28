# Paid periods, grace, pausing and admin screen (PR 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A shop's plan comes from stored paid periods (with 7-day grace), shops over their plan's limits get paused counters / paused staff, and super-admins get an `/admin` screen to record outside payments, give free time and void mistakes.

**Architecture:** New D1 table `plan_period` (migration 0006). A pure module `src/plan-state.ts` works out the plan, status and dates from a shop's periods; a pure module `src/over-limit.ts` decides which counters and staff are over the plan's limits and what banner the owner sees. `src/periods.ts` reads/writes periods and gives one `shopAccess()` answer per request, used everywhere `organization.plan` is read today. `/admin` is a new page plus `/api/admin/*` in `src/admin-api.ts`.

**Tech Stack:** Cloudflare Workers, D1, Durable Objects, TypeScript run directly by Node 24 (`node --test`), plain HTML pages with inline JS.

**Spec:** `docs/superpowers/specs/2026-11-28-plan-periods-design.md` (read it first). This plan covers only: Data (`plan_period`), Plan state, What happens when grace ends, Banners (without auto-renew), Admin screen (without Simulation controls and without subscription info). Checkout, `billing_subscription`, `billing_event`, the provider switch, the Billing section and PayMongo are PR 2 and PR 3.

## Global Constraints
- No new dependencies. No new paid services. Cloudflare free plan: at most a few extra D1 reads per request that needs the plan.
- Never collect customer personal data. Never delete counters, staff, branding, logos, reports or logs because a plan ended.
- Never break a ticket already in a queue: a paused counter refuses **new joins only**; staff within the limit can still Notify, Done and remove.
- Grace = 7 days (`GRACE_MS = 7 * 86_400_000`). Reminders start 7 days before the end (`REMIND_MS = 7 * 86_400_000`).
- `ends_at` is exclusive. All times are ms since epoch, UTC. Month/year lengths and dates shown to people use `Asia/Manila` (builder's call: shop time zone lives in each queue object, so one zone for billing).
- Plan limits stay in `src/plans.ts` (`limitsFor`, `PRICES`). Do not change them.
- `organization.plan` is no longer read or written anywhere (column stays; Better Auth's schema has it).
- `/admin` and `/api/admin/*` answer `404 Not found` to everyone who isn't a super-admin, **signed out included** (no redirect to `/login`).
- Plain-English copy, short. Keep the page scripts dependency-free.
- Repo is public: no personal payment details in code.
- Run `npm test`, `npm run check`, and `npm run smoke` (needs `npm run dev`). Never `--no-verify`. Don't commit `CLAUDE.md`.
- PR #50 (feat/pilot-ready) is open and also edits `src/pages/staff.html` and `scripts/smoke.ts`: keep edits there contained to new blocks so a later rebase is easy.

## Review Focus
1. **Blank admin reference.** Two manual payments recorded with an empty reference must both save (blank → `NULL`, never `''`, or the unique index refuses the second). Test in Task 3.
2. **Over-limit staff using the live socket or API, not just the page.** A paused staff member must get 402 on `/ws/staff`, `/api/state`, `/api/buzz|done|remove/*`, not only on `/staff`. Smoke in Task 5 via the pure `staffPaused` helper + a unit test; the route check is one line in `index.ts` covering every non-public route.
3. **Paused join error must not look like "closed".** `/api/join` on a paused counter answers **409** with `{ error: "This counter is paused. Please ask the staff." }`; 404/410 would make `customer.html` show "Closed". Smoke in Task 5.
4. **Period boundaries.** `now === ends_at` is grace, not active; `now === ends_at + GRACE_MS` is free; a comp period scheduled after paid time does not apply before its `starts_at`. Tests in Task 1.
5. **Signed-out `/admin`.** Signed out → 404, not a 302 to `/login`. Smoke in Task 7.

---

### Task 1: Plan state (pure)

**Files:**
- Create: `src/plan-state.ts`
- Test: `test/plan-state.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type PaidPlan = "pro" | "max";
  export type Cycle = "month" | "year" | "custom";
  export type Method = "paymongo" | "simulated" | "manual" | "comp";
  export interface PlanPeriod { id: string; plan: PaidPlan; cycle: Cycle; startsAt: number; endsAt: number; amountPhp: number; method: Method; voidedAt: number | null }
  export interface PlanState { plan: Plan; status: "free" | "active" | "grace"; endsAt: number | null; graceEndsAt: number | null; renewSoon: boolean; comp: boolean }
  export const GRACE_MS: number; export const REMIND_MS: number; export const BILLING_TZ = "Asia/Manila";
  export function planState(periods: readonly PlanPeriod[], now: number): PlanState;
  export function addCycle(startMs: number, cycle: "month" | "year"): number;
  export function nextPeriod(periods: readonly PlanPeriod[], cycle: "month" | "year", paidAt: number): { startsAt: number; endsAt: number };
  export function compPeriod(periods: readonly PlanPeriod[], days: number, now: number): { startsAt: number; endsAt: number };
  ```
  (`Plan` from `src/plans.ts`.)

Rules (`planState`), voided rows ignored everywhere:
- **Covering** = `startsAt <= now < endsAt`. If any: `status "active"`, `plan` = highest covering plan (max > pro).
- **Chain end:** start from the latest `endsAt` among covering periods; repeatedly extend it with any period whose `startsAt <= end` and `endsAt > end`. That is `endsAt`. `comp` = the period that gives the chain end has `method === "comp"`.
- **No covering period:** take periods with `endsAt <= now`; the latest `endsAt` among them is `E`. If `now < E + GRACE_MS`: `status "grace"`, `plan` = highest plan among periods with `endsAt === E`, `endsAt = E`, `comp` from that period. Else `status "free"`, `plan "free"`, `endsAt null`.
- `graceEndsAt = endsAt + GRACE_MS` when `endsAt` is set, else null. `renewSoon = status === "active" && endsAt - now <= REMIND_MS`.

Rules (`addCycle`): calendar month/year in `Asia/Manila` using `zonedParts` / `zonedTimeToUtc` from `src/reset-time.ts`; keep the local time of day; clamp the day to the target month's last day.

Rules (`nextPeriod`) — spec rule 2: `last` = latest `endsAt` of non-voided periods. `startsAt = last` if `last !== undefined && paidAt < last + GRACE_MS`, else `paidAt`. `endsAt = addCycle(startsAt, cycle)`.

Rules (`compPeriod`) — builder's call: free time never covers grace days already passed. `startsAt = max(now, last ?? now)`, `endsAt = startsAt + days * 86_400_000`.

- [ ] **Step 1: Write the failing tests** in `test/plan-state.test.ts`. Use a helper `p(plan, startIso, endIso, extra?)` building a `PlanPeriod` (`method "manual"`, `cycle "month"`, `amountPhp 299`, `voidedAt null`), and `t(iso)` = `Date.parse(iso)`. Tests (name → assertion):
  - "no periods is Free" → `{ plan: "free", status: "free", endsAt: null, graceEndsAt: null, renewSoon: false, comp: false }`.
  - "a period covering now is active" → Pro Nov 1–Dec 1 at Nov 10: `status "active"`, `plan "pro"`, `endsAt t(Dec 1)`, `renewSoon false`.
  - "the highest plan covering now wins" → Pro Nov 1–Dec 1 + Max Nov 15–Dec 15 at Nov 20 → `plan "max"`, `endsAt t(Dec 15)`.
  - "back-to-back periods chain" → Pro Nov 1–Dec 1 + Pro Dec 1–Jan 1 at Nov 10 → `endsAt t(Jan 1)`.
  - "a gap breaks the chain" → Pro Nov 1–Dec 1 + Pro Dec 3–Jan 3 at Nov 10 → `endsAt t(Dec 1)`.
  - "renew soon starts 7 days before the end" → Pro ending Dec 1 00:00Z: at `t(Dec 1) - REMIND_MS` → `true`; 1 ms earlier → `false`.
  - "ends_at is exclusive: the end moment is grace" → at exactly `t(Dec 1)` → `status "grace"`, `plan "pro"`, `endsAt t(Dec 1)`, `graceEndsAt t(Dec 8)`.
  - "grace lasts 7 days, then Free" → at `t(Dec 8) - 1` grace; at `t(Dec 8)` `status "free"`, `plan "free"`.
  - "in grace the plan comes from the period that ended last" → Max Oct 1–Nov 1 + Pro Nov 1–Dec 1 at Dec 3 → `plan "pro"`.
  - "a future period doesn't apply yet" → comp Pro Dec 10–Jan 10 only, at Dec 3 → `status "free"`.
  - "voided periods are ignored" → the covering Pro has `voidedAt: 1` → `status "free"`.
  - "comp is reported for free time" → comp Pro covering now → `comp: true`.
  - "addCycle keeps month ends" → (all as Manila midnight, i.e. `T16:00:00Z` the previous day) Jan 31 2027 → Feb 28 2027; Jan 31 2028 → Feb 29 2028; Feb 29 2028 + year → Feb 28 2029; Nov 28 2026 + month → Dec 28 2026.
  - "nextPeriod: first payment starts on payment day" → no periods → `startsAt === paidAt`, `endsAt === addCycle(paidAt,"month")`.
  - "nextPeriod: early renewal starts at the end" → period ending Dec 1, paid Nov 25 → `startsAt t(Dec 1)`.
  - "nextPeriod: renewal during grace keeps the schedule" → paid Dec 5 → `startsAt t(Dec 1)`.
  - "nextPeriod: after grace starts on payment day" → paid Dec 8 (= end + GRACE_MS) → `startsAt === paidAt`.
  - "nextPeriod ignores voided periods" → only period voided → `startsAt === paidAt`.
  - "compPeriod starts after paid time" → period ending Dec 1, now Nov 20, 30 days → `startsAt t(Dec 1)`, `endsAt t(Dec 31)`.
  - "compPeriod during grace starts now" → now Dec 3 → `startsAt === now`.

- [ ] **Step 2: Run to see them fail.** Run: `node --test test/plan-state.test.ts` → FAIL (module not found).

- [ ] **Step 3: Implement `src/plan-state.ts`** with the interfaces and rules above.

- [ ] **Step 4: Run.** `node --test test/plan-state.test.ts` → all pass. `npm run check` → clean.

- [ ] **Step 5: Commit.** `git add src/plan-state.ts test/plan-state.test.ts && git commit -m "feat(billing): work out a shop's plan from paid periods"`

---

### Task 2: Over-limit rules and owner banner (pure)

**Files:**
- Create: `src/over-limit.ts`
- Test: `test/over-limit.test.ts`

**Interfaces:**
- Consumes: `PlanState`, `BILLING_TZ` (Task 1); `Limits`, `Plan` (`src/plans.ts`).
- Produces:
  ```ts
  export function pausedQueueIds(queues: readonly { id: string; created_at: number }[], limit: number): Set<string>;
  export function overLimitUserIds(members: readonly { userId: string; role: string; createdAt: string }[], people: number | null): Set<string>;
  export function staffPaused(role: Role | null, userId: string, overLimit: ReadonlySet<string>): boolean;
  export function planBanner(s: PlanState, pausedCount: number): string | null;
  export function planChip(s: PlanState): string;
  export function shortDate(ms: number): string; // "Dec 5", Asia/Manila
  ```
  (`Role` from `src/access.ts`.)

Rules:
- `pausedQueueIds`: sort by `created_at`, ties by `id`; everything after the first `limit` is paused.
- `overLimitUserIds`: owner always keeps seat 1 (`role === "owner"` sorted first), the rest by `createdAt` (ISO text), ties by `userId`; members after the first `people` are over. `people === null` → empty set. Pending invites are not counted here.
- `staffPaused`: true only when `role` is `"admin"` or `"member"` and `overLimit.has(userId)`. Owner and superadmin never.
- `planBanner` (label = "Pro"/"Max"; `d = shortDate(endsAt)`, `g = shortDate(graceEndsAt)`), exact copy:
  - active + renewSoon + comp: `Your free ${L} time ends on ${d}.`
  - active + renewSoon: `Your ${L} plan ends on ${d}. Renew to keep it.`
  - grace + comp: `Your free ${L} time ended on ${d}. Renew by ${g}, or extra counters pause.`
  - grace: `Your ${L} plan ended on ${d}. Renew by ${g}, or extra counters pause.`
  - free + pausedCount 1: `You're on Free. 1 counter is paused.`; > 1: `You're on Free. ${n} counters are paused.`
  - otherwise `null`. (Builder's call: no auto-renew exists in PR 1, so every paid shop gets the 7-day warning.)
- `planChip`: free → `Free plan`; active and not renewSoon → `${L} plan`; renewSoon or grace → `${L} · ends ${d}` (grace uses `endsAt` too).
- Note: endsAt is exclusive and periods start at Manila midnight, so `shortDate(endsAt)` is the first day *without* paid time. Show it as "ends on" anyway (matches how month subscriptions are usually worded); don't subtract a day.

- [ ] **Step 1: Write the failing tests** in `test/over-limit.test.ts`:
  - "oldest counters stay on" → queues `{c,3},{a,1},{b,2}` limit 1 → paused `{b,c}`; limit 5 → empty.
  - "same creation time: id breaks the tie" → `{y,1},{x,1}` limit 1 → paused `{y}`.
  - "owner always keeps a seat; newest staff are over" → owner created last + 3 members, people 3 → over = the newest member only, owner never in the set.
  - "no staff limit means nobody is over" → people null → empty.
  - "only staff can be paused" → `staffPaused("owner", id, set with id)` false; `("superadmin", …)` false; `("member", …)` true; `("member", other id)` false.
  - "banner copy" → one assertion per copy line above, using Pro ending `2026-12-04T16:00:00Z` (= Dec 5 Manila): e.g. renewSoon → `"Your Pro plan ends on Dec 5. Renew to keep it."`; grace → `"Your Pro plan ended on Dec 5. Renew by Dec 12, or extra counters pause."`; free + 3 → `"You're on Free. 3 counters are paused."`; free + 0 → `null`; active not soon → `null`.
  - "plan chip" → `"Free plan"`, `"Pro plan"`, `"Pro · ends Dec 5"`.

- [ ] **Step 2: Run** `node --test test/over-limit.test.ts` → FAIL.
- [ ] **Step 3: Implement `src/over-limit.ts`.** `shortDate`: `new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: BILLING_TZ }).format(ms)`.
- [ ] **Step 4: Run** the file → pass; `npm run check` → clean.
- [ ] **Step 5: Commit.** `feat(billing): over-limit rules and plan banner copy`

---

### Task 3: Migration 0006 and the periods store

**Files:**
- Create: `migrations/0006_plan_period.sql`
- Create: `src/periods.ts`
- Test: `test/periods.test.ts`

**Interfaces:**
- Consumes: Task 1 types, `nextPeriod`, `compPeriod`, `planState`; Task 2 `pausedQueueIds`, `overLimitUserIds`; `queuesOf` (`src/queues.ts`), `membersOf` (`src/team.ts`), `limitsFor`.
- Produces:
  ```ts
  export interface PeriodRow extends PlanPeriod { workspaceId: string; subscriptionId: string | null; reference: string | null; note: string | null; recordedBy: string; createdAt: number; voidedBy: string | null }
  export interface NewPeriod { workspaceId: string; plan: PaidPlan; cycle: Cycle; startsAt: number; endsAt: number; amountPhp: number; method: Method; reference: string | null; note: string | null; recordedBy: string }
  export const cleanText: (v: unknown, max: number) => string | null; // trim, slice; "" -> null
  export function periodProblem(p: NewPeriod): string | null;
  export async function periodsOf(db: D1Database, workspaceId: string): Promise<PeriodRow[]>;      // all rows incl. voided, newest start first
  export async function insertPeriod(db: D1Database, p: NewPeriod, now?: number): Promise<{ id: string } | { error: "duplicate" }>;
  export async function voidPeriod(db: D1Database, id: string, by: string, now?: number): Promise<"ok" | "missing" | "already">;
  export interface ShopAccess { state: PlanState; limits: Limits; paused: Set<string>; overLimit: Set<string> }
  export async function shopAccess(db: D1Database, workspaceId: string, now?: number): Promise<ShopAccess>;
  ```

Migration (exact):
```sql
-- Paid time: one row per payment or gift of free time. A shop's plan is worked out from these on every request
-- (src/plan-state.ts); voided rows are kept but ignored. subscription_id points at billing_subscription (PR 2),
-- kept as plain text so this table never needs rebuilding.
create table "plan_period" (
  "id" text not null primary key,
  "workspace_id" text not null references "organization" ("id") on delete cascade,
  "plan" text not null check ("plan" in ('pro', 'max')),
  "cycle" text not null check ("cycle" in ('month', 'year', 'custom')),
  "starts_at" integer not null,
  "ends_at" integer not null,
  "amount_php" integer not null default 0,
  "method" text not null check ("method" in ('paymongo', 'simulated', 'manual', 'comp')),
  "subscription_id" text,
  "reference" text,
  "note" text,
  "recorded_by" text not null,
  "created_at" integer not null,
  "voided_at" integer,
  "voided_by" text,
  check ("ends_at" > "starts_at")
);
create index "plan_period_ws_idx" on "plan_period" ("workspace_id", "ends_at");
create unique index "plan_period_ref_idx" on "plan_period" ("method", "reference") where "reference" is not null;
-- Shops on Pro or Max from the old plan field get one year of free time from now (builder's call, owner can change).
insert into "plan_period" (id, workspace_id, plan, cycle, starts_at, ends_at, amount_php, method, note, recorded_by, created_at)
select lower(hex(randomblob(16))), id, plan, 'custom', strftime('%s','now') * 1000, strftime('%s','now','+1 year') * 1000, 0, 'comp',
       'moved from the old plan field', 'migration', strftime('%s','now') * 1000
from "organization" where plan in ('pro', 'max');
```

`periodProblem` copy: plan not pro/max → `"Pick Pro or Max."`; cycle invalid → `"Pick monthly, yearly or custom."`; `amountPhp` not an integer 0–1,000,000 → `"Enter the amount in whole pesos."`; start/end not finite or `endsAt <= startsAt` → `"The end date must be after the start date."`; length > 2 years (`2 * 366 * 86_400_000`) → `"That's longer than 2 years. Check the dates."`; method invalid → `"Unknown payment method."`; else null. Reference max 100 chars, note max 500 (`cleanText`).

`insertPeriod`: id `crypto.randomUUID()`; a unique-constraint failure (`/UNIQUE/` in the error message) → `{ error: "duplicate" }`, other errors rethrow.

`shopAccess` (one call per request): `periodsOf` + `queuesOf` + `membersOf` in parallel; `state = planState(periods, now)`; `limits = limitsFor(state.plan)`; `paused = pausedQueueIds(queues, limits.queues)`; `overLimit = overLimitUserIds(members, limits.people)`.

- [ ] **Step 1: Write the failing tests** in `test/periods.test.ts` (pure parts only; DB functions are covered by smoke):
  - "blank reference and note become null" → `cleanText("  ", 100) === null`, `cleanText(" ab ", 100) === "ab"`, `cleanText("x".repeat(150), 100)!.length === 100`, `cleanText(5, 100) === null`.
  - "a good manual payment passes" → `periodProblem(valid)` is `null`.
  - "bad periods are refused" → one assertion per copy line above (plan `"free"`, cycle `"week"`, amount `-1` and `2.5`, end before start, 3-year length, method `"gcash"`).
- [ ] **Step 2: Run** `node --test test/periods.test.ts` → FAIL.
- [ ] **Step 3: Write the migration and `src/periods.ts`.** Map DB snake_case columns to the camelCase fields in `periodsOf`.
- [ ] **Step 4: Run** the test file → pass. Apply locally: `npm run db:migrate:local` → `0006_plan_period.sql` applied. Check: `npx wrangler d1 execute aqona --local --command "select count(*) from plan_period"` runs. `npm run check` → clean.
- [ ] **Step 5: Commit.** `feat(billing): plan_period table and periods store`

---

### Task 4: Read the plan from periods everywhere

**Files:**
- Modify: `src/app-api.ts` (`workspacesOf` line 24–31, `/api/app/me` 80–91, queue create 106–118, `teamOf` 123–130, remove `/api/app/plan` 297–305, drop `isPlan` import)
- Modify: `src/branding.ts` (`brandingFor`)
- Modify: `src/index.ts` (`brand()` in `queueRoute`)
- Modify: `scripts/smoke.ts` (`setPlan`, line 363)

**Interfaces:**
- Consumes: `shopAccess`, `periodsOf` (Task 3), `planBanner`, `planChip` (Task 2), `planState`.
- Produces: `/api/app/me` workspace objects, **same fields as now plus new ones**:
  `{ id, name, role, plan, limits, queues: [{ id, slug, name, paused }], home, billing: { status, endsAt, graceEndsAt, renewSoon, comp }, chip, banner, accessPaused }`
  - `plan` = `state.plan`, `limits` = `limitsFor(state.plan)` (pages keep working unchanged).
  - `banner` = `planBanner(state, paused.size)` for owners, `null` for others. `chip` = `planChip(state)`.
  - `accessPaused` = `staffPaused(role, userId, overLimit)`.
- `brandingFor(db, workspaceId, now = Date.now())` keeps its return shape `{ plan, branding }`; `plan` now comes from `planState(periods)`, not `organization.plan`.

Steps:
- [ ] **Step 1: Change smoke first (it's the test here).** Replace `setPlan` so `setPlan("pro")` inserts a comp Pro period covering now (starts `now - 60_000`, ends `now + 30 days`, `recorded_by 'smoke'`) and `setPlan("free")` sets `voided_at` on every `plan_period` row of `WS`, both via `wrangler d1 execute aqona --local`. Keep the `WS.replace(/'/g, "")` guard. Run `npm run smoke` against the old code: the branding section's "owner saves branding on Pro" FAILS (plan still read from `organization.plan`).
- [ ] **Step 2: Implement.** `workspacesOf` stops selecting `o.plan`. `/me` calls `shopAccess` per workspace. Queue creation uses `shopAccess(...).limits` and names the next plan from `state.plan`. `teamOf` uses `shopAccess` (keep its `{ plan, limits, members, invites, seatsLeft }` shape; reuse its `members`). `brandingFor` reads branding with one query and periods via `periodsOf`. Delete `/api/app/plan`.
- [ ] **Step 3: Verify.** `npm test` → all pass. `npm run check` → clean. `grep -rn "o.plan\|\.plan from\|set plan" src` → no hits outside `src/auth.ts`'s schema line. Restart `npm run dev` (migration applied in Task 3), `npm run smoke` → ALL PASSED.
- [ ] **Step 4: Commit.** `feat(billing): read every shop's plan from its paid periods`

---

### Task 5: Pause counters and over-limit staff

**Files:**
- Modify: `src/index.ts` (`/q/<slug>` block lines 124–145, `queueRoute` 174–264)
- Modify: `src/pages/customer.html` (join card), `src/pages/display.html`, `src/pages/poster.html`
- Modify: `scripts/smoke.ts` (new section after the branding/reports/log sections, before account deletion)

**Interfaces:**
- Consumes: `shopAccess` (Task 3), `staffPaused`, `pageBrand`.
- Produces: template placeholders `__PAUSED__` (`"true"`/`"false"`) in `display.html` and `poster.html`; `QUEUE.paused` (boolean) in `customer.html`'s injected `QUEUE` JSON.

Rules:
- In `handle`, for a `/q/<slug>` request, compute `access = await shopAccess(env.DB, row.workspace_id)` **only** when needed: non-public routes, `/join`, `/display`, `/qr`, `/api/join`. Pass it into `queueRoute` (new optional parameter) and use `access.state.plan` for `brand()` instead of a second read (`brandingFor` may take an optional known plan, or read branding only).
- After `allows(...)` passes on a non-public route: `if (staffPaused(role, session.user.id, access.overLimit))` → page: `html('<!doctype html><meta charset=utf-8><p>Your access to this shop is paused until the owner renews the plan.</p>', 402)`; API / socket: `json({ error: "Your access to this shop is paused until the owner renews the plan." }, 402)`. This covers `/staff`, `/qr`, `/api/state`, `/ws/staff`, buzz/done/remove, reset/settings.
- `/api/join` on a paused counter (`access.paused.has(row.id)`), before `guardJoin`: `json({ error: "This counter is paused. Please ask the staff." }, 409)`.
- `/join` (not `/t/<id>`): inject `{ ...info, paused }`. Customer page: when `QUEUE.paused`, hide the Take a number button and show `This counter is paused. Please ask the staff.` in the join card. Ticket pages (`/t/<id>`) are unchanged.
- `/display` and `/qr`: when paused, show `This counter is paused.` where the join QR would be (no QR drawn). Builder's call: a TV picks up a pause or un-pause on its next reload; no extra polling.
- Staff API on a paused counter (buzz/done/remove by in-limit staff) keeps working.

- [ ] **Step 1: Write the smoke checks first** (new section "plans: grace and pausing", owner A, shop `WS`, using `setPlan` plus a new `setPeriod(startMs, endMs)` helper that voids all rows then inserts one comp Pro row):
  - `setPlan("pro")` → A creates a second counter `Q2` (`POST /api/app/queues`) → ok; join on Q2 → 200; keep that ticket id `t2`.
  - `setPeriod(now - 33 days, now - 3 days)` (grace) → `/api/app/me` shows `plan "pro"`, `billing.status "grace"`, banner starts `"Your Pro plan ended on"`; join on Q2 → 200.
  - `setPeriod(now - 40 days, now - 10 days)` (after grace) → `/me` `plan "free"`, Q2 `paused: true`, first counter `paused: false`, banner `"You're on Free. 1 counter is paused."`.
  - join on Q2 → **409** with `"This counter is paused. Please ask the staff."`; join on the first counter → 200.
  - Q2 join page HTML contains `"paused":true`; Q2 `/display` contains `This counter is paused.`.
  - owner Notify on `t2` (`POST Q2/api/buzz/<t2>`) → 200 (waiting ticket still served).
  - `setPlan("pro")` → join on Q2 → 200 again.
  - Then delete Q2 so later sections see one counter.
  Run against current code → the paused checks FAIL.
- [ ] **Step 2: Add the `staffPaused` route check, the join refusal, the injected flags and the page changes.**
- [ ] **Step 3: Verify.** `npm test`, `npm run check` clean; restart dev; `npm run smoke` → ALL PASSED. Screenshot the paused join page at 390 px: `google-chrome --headless=new --window-size=390,844 --virtual-time-budget=4000 --screenshot=<scratchpad>/paused-join.png <Q2 url>` and look at it.
- [ ] **Step 4: Commit.** `feat(billing): pause counters and staff over the plan's limits`

---

### Task 6: Owner banners, plan chip, paused banners; remove the plan menus

**Files:**
- Modify: `src/pages/app.html` (plan chip lines 190–197, `applyPlan` 299–318, shop render ~358–380)
- Modify: `src/pages/staff.html` (plan chip/menu 288–295, `applyPlan` ~960–975, `/api/app/me` handler ~1024–1034)

**Interfaces:**
- Consumes: `/api/app/me` fields from Task 4 (`chip`, `banner`, `billing`, `queues[].paused`, `accessPaused`, `superadmin`).

Rules:
- Delete both `planMenu` `<details>` blocks, their CSS, and the `/api/app/plan` fetch. The plan chip shows for everyone (owners and super-admins alike) with text from `w.chip`; Free keeps `Free plan · <span>See Pro</span>`.
- Super-admins get an `Admin` link to `/admin` in the account menu of both pages.
- Owner banner: when `w.banner` is set, show it at the top of the dashboard Home and of the owner's counter page, with one button: `Renew` (status active/grace) or `Upgrade` (free), which opens the existing upgrade modal (`openUpgrade('plan')` on the staff page; `/#pricing` link on app.html). Paid plans can't be bought yet in PR 1, so the modal's "coming soon" note stays.
- Paused counter (staff page, current queue has `paused: true`): banner above the queue list: `Paused: no new customers can join. ${waiting} still waiting.` where `waiting` = live count of waiting tickets from page state; owner gets the `Renew` button, staff get `Ask the owner to renew.`.
- Use existing classes (`.card`, `.fullbar`, `.btn`) — no new look.

- [ ] **Step 1: Make the changes.**
- [ ] **Step 2: Verify by eye.** With dev running and A's shop set to the "after grace, 2 counters" state from Task 5 (reuse the smoke helpers manually or `wrangler d1 execute`), screenshot signed-in pages (the CDP script used for PR #50 screenshots) at 1280 px and 390 px: `/app`, Q2 `/staff`. Check: banner text, chip text, no plan menu, Admin link only for a super-admin. Save PNGs in the scratchpad for the PR.
- [ ] **Step 3:** `npm test`, `npm run check`, `npm run smoke` → all pass (smoke has a check that the staff page parses: keep it green).
- [ ] **Step 4: Commit.** `feat(billing): plan banners and chip from paid periods; remove the in-shop plan switch`

---

### Task 7: Admin screen

**Files:**
- Create: `src/admin-api.ts`
- Create: `src/pages/admin.html`
- Modify: `src/index.ts` (route `/admin` and `/api/admin/*` next to the `/login` / `/app` block)
- Modify: `.dev.vars.example` (+ the local `.dev.vars`, gitignored): `SUPERADMIN_EMAILS=smoke-admin@aqona.test`
- Modify: `scripts/dev-login.ts` (on a 429 from send-code, wait 65 s and try once more)
- Modify: `scripts/smoke.ts` (admin section at the end, before account deletion)
- Test: `test/admin.test.ts`

**Interfaces:**
- Consumes: `isSuperadmin`, `getSession`, `sameOrigin`; Task 1–3 functions; `PRICES`.
- Produces:
  ```ts
  export async function handleAdmin(request: Request, env: Env, session: SessionInfo | null): Promise<Response>;
  export function monthStart(now: number): number;          // first ms of the current Asia/Manila month
  export function signupsByDay(createdAtIso: readonly string[], now: number, days?: number): { date: string; count: number }[]; // Manila dates, oldest first, zero-filled, default 30
  ```

Routes (all: not super-admin or no session → `new Response("Not found", { status: 404 })`; non-GET also needs `sameOrigin`):
- `GET /admin` → `admin.html` (gets `X-Robots-Tag: noindex` from `withRobotsHeader`; check it does).
- `GET /api/admin/shops` → `{ shops: [{ id, name, ownerEmail, createdAt, counters, paused, people, state }] }`, newest first. One query for shops + owner email, one grouped count each for queues and members, one for all periods; `planState` per shop in JS. `paused` = `counters - limitsFor(state.plan).queues` floored at 0.
- `GET /api/admin/shops/<id>` → `{ shop, state, periods: PeriodRow[] (newest start first, voided included), next: { month: {startsAt, endsAt}, year: {startsAt, endsAt} }, prices: PRICES }`; unknown id → 404 `{ error: "No such shop." }`.
- `POST /api/admin/periods` body `{ workspaceId, kind: "manual" | "comp", plan, cycle?, amountPhp?, startsAt?, endsAt?, days?, reference?, note? }`:
  - `manual`: `cycle` month/year/custom, `amountPhp`, `startsAt`, `endsAt` from the body (the page prefills them from `next`), method `manual`.
  - `comp`: `days` integer 1–366 (else 400 `"Enter 1 to 366 days."`), dates from `compPeriod`, `cycle "custom"`, amount 0, method `comp`, `reference null`.
  - `recordedBy` = session email. `periodProblem` → 400 with its text. Duplicate → 409 `"That reference is already recorded."`. Unknown shop → 404. OK → `{ id }`.
- `POST /api/admin/periods/<id>/void` → `ok` → `{ ok: true }`; `missing` → 404; `already` → 409 `"Already voided."`.
- `GET /api/admin/overview` → `{ payments: (PeriodRow & { shop })[] newest created first, limit 200; monthTotal; monthCount; payingShops; signups }`. `monthTotal`/`monthCount` = non-voided, `amount_php > 0`, `created_at >= monthStart(now)`. `payingShops` = distinct shops whose `planState` is active or grace and whose covering/last period has `amountPhp > 0`. `signups = signupsByDay(all organization.createdAt, now)`.

Page (`admin.html`, reuse the look of `app.html`: same fonts, colours, `.card`, `.btn`): three tabs in the URL hash — **Shops** (search box filtering name/email, filter chips All / Paid / Grace / Ending in 7 days, table: name, owner email, plan state e.g. `Pro · active` / `Pro · grace` / `Free`, ends on, counters (`3 (1 paused)`), people, created), **Payments** (month total + count + paying shops at the top, then the list; voided rows struck out), **Sign-ups** (30 rows or a simple bar list, date + count). Clicking a shop opens its detail: periods list with a **Void** button (`confirm("Void this record? The shop's plan is worked out again right away.")`), **Record outside payment** form (plan, cycle, amount prefilled from `PRICES`, start/end as `datetime-local` prefilled from `next`, reference, note), **Give free time** form (plan, days, note). Dates shown in Asia/Manila. Errors shown inline from `error`.

- [ ] **Step 1: Write the failing tests** in `test/admin.test.ts`:
  - "month start is Manila midnight on the 1st" → `monthStart(Date.parse("2026-11-28T10:00:00Z")) === Date.parse("2026-10-31T16:00:00Z")`; `monthStart(Date.parse("2026-11-30T17:00:00Z")) === Date.parse("2026-11-30T16:00:00Z")` (already Dec 1 in Manila).
  - "sign-ups are grouped by Manila date and zero-filled" → `["2026-11-27T17:00:00Z","2026-11-28T01:00:00Z","2026-11-26T03:00:00Z"]` at now `2026-11-28T10:00:00Z`, days 3 → `[{date:"2026-11-26",count:1},{date:"2026-11-27",count:0},{date:"2026-11-28",count:2}]`.
- [ ] **Step 2: Write the smoke checks** (admin section): `cookieAdmin = await devLogin("smoke-admin@aqona.test", B)`; if `GET /api/admin/shops` with it isn't 200, fail with `set SUPERADMIN_EMAILS=smoke-admin@aqona.test in .dev.vars and restart npm run dev`. Then:
  - signed out: `/admin` → 404 (no `Location` header), `/api/admin/shops` → 404.
  - owner A: `/admin` → 404, `/api/admin/shops` → 404, `POST /api/admin/periods` → 404.
  - admin: `/admin` → 200 with `X-Robots-Tag: noindex`; shops list contains `WS`.
  - admin gives 30 days Pro (`kind "comp"`) to `WS` → `{ id }`; A's `/me` plan `"pro"`.
  - admin records manual Pro month, `reference ""` twice → both 200 (Review Focus 1); with `reference "smoke-ref-<run>"` twice → second is 409.
  - bad manual (end before start) → 400.
  - admin voids every period of `WS` → A's `/me` plan `"free"`; voiding again → 409.
  - overview `monthCount` grew by the 2 manual payments recorded above (read it before and after).
  - Run against current code → FAIL.
- [ ] **Step 3: Implement** `src/admin-api.ts`, the routes in `src/index.ts`, `admin.html`, the `.dev.vars.example` line, the `dev-login.ts` retry.
- [ ] **Step 4: Verify.** `node --test test/admin.test.ts` → pass; `npm test`, `npm run check` clean; restart dev; `npm run smoke` → ALL PASSED. Screenshot `/admin` (Shops, a shop's detail, Payments) at 1280 px and 390 px into the scratchpad and look at them.
- [ ] **Step 5: Commit.** `feat(admin): admin screen to record payments, give free time and void records`

---

### Task 8: Docs and PR

**Files:**
- Modify: `docs/BACKLOG.md` (B1, B2, B3 → `[x]` with "PR <n>"; B4 now reads "card or Maya with auto-renew via PayMongo Subscriptions, no GCash; PR 2 simulated, PR 3 PayMongo test mode")
- Local only (not committed): `CLAUDE.md` plans paragraph — plan comes from `plan_period`, `/admin` replaces the super-admin plan switch.

- [ ] **Step 1:** Update `docs/BACKLOG.md`; commit `docs(backlog): paid periods and admin screen built`.
- [ ] **Step 2:** Final run: `npm test`, `npm run check`, `npm run smoke` (fresh dev server) → record the exact counts for the PR.
- [ ] **Step 3:** Push `feat/plan-periods`, open the PR with `~/.claude/templates/pr-template.md` (every section; plain English; test table with normal / edge / negative rows such as "give 30 days Pro → shop is Pro", "plan ended 3 days ago → still Pro with banner", "plan ended 10 days ago → second counter refuses new customers"; list the real test files; link backlog B1–B3; note: needs `npm run db:migrate` on deploy, the one live Max shop becomes a 1-year comp period, PR #50 conflicts expected in `staff.html`/`smoke.ts`). **Do not merge or deploy.**
