# Abuse Protection (D1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (owner chose native execution for this project). Steps use checkbox (`- [ ]`) syntax.

**Goal:** Customers can report a shop, Aqona's admins can turn a shop off (and back on), and staff can clear every waiting ticket at once.

**Architecture:** Reports and the "off" switch live in D1 (migration 0009, `src/moderation.ts`). The off flag rides along in the cached slug lookup (`findQueueBySlug`), so `/q/<slug>` requests pay no extra read; `src/index.ts` answers "unavailable" for a turned-off shop to everyone but super-admins, and the queue's Durable Object closes its sockets when told. Clear waiting is a new pure method in `queue-core.ts` behind a staff route.

**Tech Stack:** Cloudflare Workers, D1, Durable Objects, Workers rate limiting, Turnstile.

**Spec:** `docs/superpowers/specs/2026-11-29-abuse-protection-design.md`

## Global Constraints
- Nothing about the reporter is stored: no name, email, phone or IP. The IP is used only as the rate-limit key.
- Reports never turn a shop off by themselves. Turning off never deletes data and never touches billing.
- Report reasons: `fake` ("It's fake or a scam"), `offensive` ("The name or content is offensive"), `spam` ("It's spam"), `other` ("Something else"). Details optional, at most 500 characters.
- Report limit: 3 a minute per device per shop (`REPORT_LIMIT`, namespace `1003`), plus Turnstile with action `report` when `TURNSTILE_SECRET_KEY` is set.
- Unavailable copy: page "This shop is unavailable."; API `403 {"error":"unavailable","message":"This shop is unavailable."}`; owner banner "Aqona turned this shop off. Message Aqona if you think this is a mistake."
- Super-admins (`isSuperadmin`) still reach a turned-off shop's pages.
- Clear waiting removes only `waiting` tickets; numbering continues; staff and owner may use it.
- Plain English copy, no new dependencies, no new costs. Never `--no-verify`. Don't commit CLAUDE.md.

## Review Focus
1. A turned-off shop must refuse every public and staff route for non-admins, including live connections and `/api/join` (not only pages). Test: smoke checks join page, ticket page, `/api/join`, `/api/status/<id>`, `/staff`, `/api/state`, display.
2. The report page must keep working for a turned-off shop (the unavailable page links to it). Test: smoke reports a turned-off shop.
3. Clear waiting must not touch called tickets (buzzing, coming, noshow) or done ones. Test: unit test in Task 1.
4. A report flood from one device stops at 3 a minute without storing the address. Test: smoke sends 4, the 4th gets 429; `shop_report` has no address column.
5. Turning back on restores everything within the cache window (the admin's own isolate at once). Test: smoke turns off, on, then joins.

---

### Task 1: Clear waiting

**Files:**
- Modify: `src/queue-core.ts` (new `clearWaiting`), `src/queue-do.ts` (route), `src/access.ts` (RULES), `src/activity.ts` (`EventKind` `clearwaiting`), `src/pages/staff.html` (button)
- Test: `test/queue-core.test.ts`, `test/access.test.ts`, `test/activity.test.ts`

**Interfaces:**
- Produces: `QueueCore.clearWaiting(): Ticket[]` (removed tickets, oldest first); route `POST /q/<slug>/api/clear-waiting` (need `staff`) → `{ ok: true, removed: number }`; `EventKind` gains `"clearwaiting"` with text `{ what: "Removed (Clear waiting)", who: "" }`.

- [ ] **Step 1: Failing tests**
  - `queue-core.test.ts` "Clear waiting removes only waiting tickets and keeps the numbering": join 4, buzz #2, ack #3 (coming), done #4 … (use existing helpers); `clearWaiting()` returns the waiting ones only; tickets left are the called/done ones; next `join` gets the next number; `waitingCount()` is 0; a second call returns `[]`.
  - `access.test.ts`: `classifyQueuePath("/api/clear-waiting", "POST")` → `{ need: "staff", forward: "/api/clear-waiting" }`; GET → null.
  - `activity.test.ts`: `EVENT_TEXT.clearwaiting.what === "Removed (Clear waiting)"`.
- [ ] **Step 2: Run** `node --test test/queue-core.test.ts test/access.test.ts test/activity.test.ts` — Expected: FAIL (no `clearWaiting`, route null, no text).
- [ ] **Step 3: Implement**
  - `clearWaiting()` deletes each `waiting` ticket the same way `act("remove")` does (tickets map + `changes`).
  - DO route `/api/clear-waiting` (POST): logs `clearwaiting` per removed ticket with the actor, saves, closes each removed ticket's sockets with reason `"removed"`, notifies customers and staff, syncs the alarm.
  - Staff page: "Clear waiting" button in the queue toolbar, disabled when nobody waits; `confirm("Remove all N waiting customers? Their tickets end. Numbers keep counting.")`.
- [ ] **Step 4: Run** the three test files and `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(queue): staff can clear every waiting ticket at once`

### Task 2: Report this shop

**Files:**
- Create: `src/moderation.ts`, `migrations/0009_moderation.sql`, `src/pages/report.html`
- Modify: `src/join-guard.ts` (action parameter), `src/access.ts` (RULES), `src/index.ts`, `src/pages/customer.html` (footer link), `wrangler.jsonc` (`REPORT_LIMIT`), `worker-configuration.d.ts` (regenerate with `npx wrangler types`)
- Test: `test/moderation.test.ts`, `test/join-guard.test.ts`, `test/access.test.ts`

**Interfaces:**
- Produces:
  - `type ReportReason = "fake" | "offensive" | "spam" | "other"`; `REPORT_REASONS: Record<ReportReason, string>` (labels above).
  - `parseReport(body: unknown): { ok: true; reason: ReportReason; details: string } | { ok: false; error: string }`.
  - `insertReport(db, r: { workspaceId: string; queueId: string; reason: ReportReason; details: string }, now?): Promise<void>`.
  - Migration 0009: `shop_report(id, workspace_id, queue_id, reason, details, created_at, handled_at, handled_by)`, `shop_block(workspace_id primary key, reason, blocked_by, blocked_at)`, `shop_block_event(id, workspace_id, action 'off'|'on', reason, by, at)`. No foreign keys to `organization`: reports and switch history stay if a shop is deleted.
  - `guardJoin({ …, action?: string })` and `verifyTurnstile({ …, action?: string })`, default `JOIN_ACTION`.
  - Routes: `GET /q/<slug>/report` (public page), `POST /q/<slug>/api/report` (public) → `{ ok: true }` / 400 `{ error }` / 429 `{ error: "busy" }` / 403 `{ error: "check" }`.

- [ ] **Step 1: Failing tests**
  - `moderation.test.ts` "a report needs a known reason; details are optional, trimmed and at most 500 characters": `{reason:"fake"}` → ok with `details: ""`; `{reason:"spam", details:"  x  "}` → `"x"`; 501 characters → `{ ok:false, error:"Keep the details under 500 characters." }`; `{reason:"nope"}` and `null` → `{ ok:false, error:"Pick what's wrong." }`; control characters in details are removed.
  - `join-guard.test.ts`: a Turnstile reply with `action: "report"` passes `verifyTurnstile({ …, action: "report" })` and fails the default (join) check.
  - `access.test.ts`: `/report` GET public; `/api/report` POST public.
- [ ] **Step 2: Run** those tests — Expected: FAIL.
- [ ] **Step 3: Implement**
  - `src/moderation.ts` with the functions above. Store the details with control characters stripped.
  - `index.ts`: report routes are handled before the turned-off check (Task 3), so they work for a turned-off shop. POST uses `guardJoin({ limiter: env.REPORT_LIMIT, action: "report", … })`.
  - `report.html`: the form from the spec (four radio reasons, optional details, "Don't type your name, phone number or other personal details.", Turnstile action `report`), "Thanks. Aqona will look into it." after sending, "Too many reports from this device. Try again in a minute." on 429. Customer page look.
  - `customer.html`: small "Report this shop" link at the bottom of the join and ticket views → `BASE + "/report"`.
- [ ] **Step 4: Run** `npm test` and `npm run check` — Expected: PASS, clean.
- [ ] **Step 5: Commit** `feat(moderation): customers can report a shop`

### Task 3: Turn a shop off

**Files:**
- Modify: `src/moderation.ts`, `src/queues.ts` (`QueueRow.blocked`), `src/index.ts`, `src/queue-do.ts` (`/internal/kick`), `src/admin-api.ts`, `src/pages/admin.html`, `src/app-api.ts` (`blocked` on `/api/app/me` workspaces), `src/pages/app.html` (banner), `src/pages/customer.html`, `src/pages/staff.html`, `src/pages/display.html` (reload on unavailable), new `src/pages/unavailable.html`
- Test: `test/moderation.test.ts`, `scripts/smoke.ts`

**Interfaces:**
- Consumes: Task 2 tables, `insertReport`.
- Produces:
  - `setBlocked(db, workspaceId, on: boolean, by: string, reason: string, now?): Promise<boolean>` (false when already in that state); `blockHistory(db, workspaceId)`; `reportsList(db, state: "open" | "handled")` (with shop name, a queue slug, open-report count per shop); `markHandled(db, id, by, now?)`.
  - `QueueRow` gains `blocked: boolean` (query joins `shop_block`).
  - Admin API: `GET /api/admin/reports?state=open|handled`; `POST /api/admin/reports/<id>/handled`; `POST /api/admin/shops/<id>/block {reason}` (reason 1–200 chars) and `/unblock`. Shops list rows gain `blocked`; shop detail gains `blocked`, `blockHistory`, `autoRenew`.
  - DO `POST /internal/kick`: closes every WebSocket with reason `"unavailable"`.

- [ ] **Step 1: Failing test** `moderation.test.ts` "turning a shop off needs a short reason": pure `blockReasonProblem(reason: unknown): string | null` returns "Say why, in 200 characters or less." for empty, whitespace-only, non-string or over 200 characters, else null. (The database parts are covered by smoke in Step 4.) Run — Expected: FAIL.
- [ ] **Step 2: Implement**
  - `index.ts`: after the report routes, `if (row.blocked && !(await isAdminRequest()))`: pages → `unavailable.html` (403, with the report link); everything else, including live connections → `403 {"error":"unavailable","message":"This shop is unavailable."}`. `isAdminRequest` = session cookie present and `isSuperadmin`; it is only computed for turned-off shops.
  - Admin block/unblock: `setBlocked`, `forgetSlug` for each of the shop's queues, then `/internal/kick` on each queue's Durable Object (best effort; logged on failure).
  - Pages: customer, staff and display reload when an API answers 403 `unavailable` (the reload shows the unavailable page). The socket close reason `"unavailable"` starts the same check.
  - `admin.html`: Reports tab (open/handled), "Off" badge and "Turned off" filter on Shops, Turn off / Turn back on with reason prompt and history in shop detail, "This shop pays by auto-renew" when `autoRenew`.
  - `app.html`: red banner on a `blocked` workspace with the owner copy above.
- [ ] **Step 3: Run** `npm test`, `npm run check` — Expected: PASS, clean.
- [ ] **Step 4: Smoke** (`scripts/smoke.ts`, new section "Abuse protection"):
  - report: page has the four reasons; POST saves (admin sees it in open reports); bad reason 400; 4th report in a minute 429; reporter fields absent.
  - clear waiting: customer can't (401/403), staff can; only waiting tickets go; a cleared customer's status is `gone`.
  - turn off (as admin): owner sees `blocked` and the banner text; join page, ticket page, display, `/api/join`, `/api/status/<id>`, `/staff`, `/api/state`, `/ws/display` refused for the public and the owner; admin can still open `/staff`; the report page still works.
  - turn back on: joins work again; history shows off then on with the reason; Mark handled moves a report to handled; owners get 404 on the new admin APIs.
- [ ] **Step 5: Run** smoke (dev env as in CLAUDE.md, `--test-scheduled`) — Expected: ALL PASSED.
- [ ] **Step 6: Commit** `feat(moderation): admins can turn a shop off and back on`

### Task 4: Wrap up
- [ ] Privacy notice line: "If you report a shop, we keep the reason and details you type, but nothing about you." (`src/pages/privacy.html`).
- [ ] Tick D1 in `docs/BACKLOG.md` only after #50 merges (file not on this branch); note it in the PR.
- [ ] Final whole-branch review (fresh reviewer), fix Critical/Important with tests, then the PR (template, Julynard).
