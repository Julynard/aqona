# Serving windows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One counter (one QR, one line) can be served from several named windows; every call tells the customer which window.

**Architecture:** Windows are a list in the counter's settings inside its Durable Object; each ticket stores the window
id and name that last called it. The Worker passes the plan's window limit to the DO in a header it alone sets; the DO
saves it. Pure rules live in a new `src/windows.ts` and in `QueueCore`; pages read window names from the existing
broadcasts.

**Tech Stack:** TypeScript on Cloudflare Workers + Durable Objects (SQLite), plain HTML/JS pages, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-14-serving-windows-design.md`

## Global Constraints

- Free 1 window per counter, Pro up to 5, Max up to 10 (`Limits.windows` in `src/plans.ts`).
- With 1 active window (every Free counter) nothing changes anywhere: no picker, no window names, today's words.
- "Counter" keeps its meaning (own QR, own line). The new thing is "window"; default names "Window 1", "Window 2"…
- Customer pages, the alert and the TV show only the window's own name, never the word "window" on its own.
- Customer pages never say "shop" (`test/page-words.test.ts`).
- Core rules stay synchronous: no `await` between reading and writing queue state.
- Strict CSP: new buttons use `data-click` / `data-change`, listed one per line in the page's `const ACTIONS = { … };`.
- No D1 migration. The DO's own `events` table gets a column, added in code if missing.
- No new per-phone requests: window names ride on existing broadcasts.
- English and Taglish for every new customer-facing line; the owner reviews Taglish in the PR.

## Review Focus

1. A device saved on a window that was removed or paused taps Notify → refused with "Pick your window again", picker
   opens, nothing is called. (Task 2 test `buzz with a removed window is refused`; Task 4 handles the error.)
2. Owner renames a window while a customer is called to it → phone, TV and staff list show the new name.
   (Task 2 test `renaming a window updates tickets called to it`.)
3. Shop downgrades to Free with 3 windows saved → only the first is active, multi-window UI disappears, saved names
   stay, owner can still save the list without adding. (Task 1 tests `activeWindows` and `cleanWindows` growth rule.)
4. Two windows Notify the same waiting ticket at once → the later call wins and the ticket shows one window
   (DO handles one request at a time; Task 2 test `notify from another window moves the ticket`).
5. Window names with HTML characters (`<b>Room</b>`) → shown as text everywhere (pages escape; Task 5 browser check
   uses such a name).

---

### Task 1: Window rules and plan limit

**Files:**
- Create: `src/windows.ts`
- Modify: `src/plans.ts` (`Limits`, `FREE_LIMITS`, `PRO_LIMITS`, `MAX_LIMITS`, top comment)
- Test: `test/windows.test.ts`

**Interfaces:**
- Produces:
  - `export interface ServingWindow { id: string; name: string }`
  - `export const WINDOW_NAME_MAX = 30`
  - `export const WINDOWS_HEADER = "X-Aqona-Windows"` (set only by the Worker)
  - `export function activeWindows(all: readonly ServingWindow[], limit: number): ServingWindow[]` — the first
    `max(1, limit)` windows, in order.
  - `export function cleanWindows(input: unknown, prev: readonly ServingWindow[], limit: number, newId: () => string): { ok: true; windows: ServingWindow[] } | { ok: false; error: string; upgrade?: true }`
  - `export function parseLimitHeader(v: string | null): number | null` — integer 1–100, else null.
  - `Limits.windows: number` (1 / 5 / 10).

Rules for `cleanWindows`: input is an array of `{ id?: string; name: string }` in display order. Names trimmed, 1–30
characters, no two the same ignoring case. A known `id` (in `prev`) keeps its id; a missing or unknown id gets
`newId()`. Empty array allowed (= no windows, today's behaviour). More than 10 entries is always refused. A list
longer than `limit` is refused with `upgrade: true` **only if it is longer than `prev`** (after a downgrade the owner
can still rename, reorder and remove).

- [ ] **Step 1: Write failing tests** in `test/windows.test.ts`:
  - `activeWindows keeps the first ones up to the limit` — 3 windows, limit 1 → first only; limit 5 → all 3; limit 0 → first only.
  - `cleanWindows keeps known ids and gives new ones` — prev `[{id:"a",name:"Window 1"}]`, input `[{id:"a",name:" Room 1 "},{name:"Room 2"}]`, limit 5 → `[{id:"a",name:"Room 1"},{id:<newId>,name:"Room 2"}]`.
  - `cleanWindows refuses empty, long and repeated names` — `""`, 31 chars, `"Room 1"` + `"room 1"` each → `ok:false`.
  - `cleanWindows refuses growing past the plan limit` — prev 1, input 2, limit 1 → `{ok:false, upgrade:true}`.
  - `after a downgrade the owner can still rename and remove` — prev 3, input 3 renamed, limit 1 → ok; input 2 → ok.
  - `cleanWindows refuses more than 10 and non-arrays`.
  - `parseLimitHeader` — `"5"`→5, `"0"`/`"abc"`/`null`/`"101"`→null.
  - In `test/plans`-style assertion (add to `test/windows.test.ts`): `limitsFor("free").windows === 1`, pro 5, max 10.
- [ ] **Step 2:** `node --test test/windows.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement `src/windows.ts`; add `windows` to `Limits` and the three limit objects; mention it in the comment at the top of `src/plans.ts`.
- [ ] **Step 4:** `node --test test/windows.test.ts` → PASS; `npm run check` → no type errors (fix any `Limits` literals elsewhere).
- [ ] **Step 5:** Commit `feat(windows): window rules and per-plan window limit`.

---

### Task 2: Queue rules (QueueCore, alert words)

**Files:**
- Modify: `src/queue-core.ts` (`Settings`, `DEFAULT_SETTINGS`, `Meta`, `Ticket`, `ListedTicket`, `DisplayView`,
  `CustomerView`, `ActResult`, `act`, `customerView`, `customerViews`, `list`, `displayView`, `pushPayload`)
- Modify: `src/i18n.ts` (`alertBody`)
- Test: `test/queue-core.test.ts`, `test/i18n.test.ts`

**Interfaces:**
- Consumes: Task 1 `ServingWindow`, `activeWindows`, `cleanWindows`.
- Produces:
  - `Settings.windows: ServingWindow[]` (default `[]`); `Meta.windowLimit?: number` (missing = 1).
  - `Ticket.window?: string | null; Ticket.windowName?: string | null`.
  - `QueueCore.windowLimit(): number`, `QueueCore.setWindowLimit(n: number): void` (touches meta only when changed),
    `QueueCore.activeWindows(): ServingWindow[]`.
  - `QueueCore.setWindows(input: unknown, newId: () => string): { ok: true } | { ok: false; error: string; upgrade?: true }`
    — uses `cleanWindows(input, settings.windows, windowLimit(), newId)`; on success saves and sets `windowName` to the
    new name on every buzzing/coming ticket whose `window` id is still in the list.
  - `act(action: string, id: string, now?: number, opts?: { window?: unknown }): ActResult`; `ActResult.error?: "window"`.
    On `buzz`: if `activeWindows().length > 1`, `opts.window` must be an active id, else
    `{ ok:false, changed:false, ticket, error:"window" }` and nothing changes; when valid, set `t.window` and
    `t.windowName`. With ≤ 1 active window set both to `null`.
  - `CustomerView.windowName: string | null` (the ticket's `windowName` while buzzing/coming/noshow, else null).
  - `ListedTicket.windowName: string | null`.
  - `DisplayView.windows?: Record<number, string>` (number → window name for calling tickets that have one; omitted when none).
  - `alertBody(name: string, queueName: string, windowName?: string | null): string`; `pushPayload` passes `t.windowName`.
    Exact copy: EN `"{Name}, go to {window} at {queue}."` / `"Go to {window} at {queue}."` (drop `" at {queue}"` when no
    queue name); FIL `"{Name}, pumunta sa {window} ng {queue}."` / `"Pumunta sa {window} ng {queue}."`. No window = today's text.

- [ ] **Step 1: Write failing tests** in `test/queue-core.test.ts` (use the file's `join`, `NOW`, `newId` helpers; call `setWindowLimit(5)` before adding several windows):
  - `with one window, Notify works as before and stores no window` — no windows set; `act("buzz", id, NOW)` ok, `window` null.
  - `with several windows, Notify must name an active window` — limit 5, windows A,B; buzz without window → `error:"window"`, status still `waiting`; buzz with B → `windowName === "B"`.
  - `buzz with a removed window is refused` — set A,B; remove B via `setWindows`; buzz with B's id → `error:"window"`.
  - `buzz with a paused window is refused` — `setWindowLimit(5)`, windows A,B,C, then `setWindowLimit(2)`: buzz with C's id → refused, with B's id → ok.
  - `notify from another window moves the ticket` — buzz with A then B → `windowName "B"`, `claimBy` restarted (later than first).
  - `renaming a window updates tickets called to it` — buzz with A; rename A to "Room 9" → `customerView(id).windowName === "Room 9"`, `list()[0].windowName === "Room 9"`.
  - `removing a window leaves called tickets with the old name` — buzz with B; remove B → `customerView(id).windowName === "B"`.
  - `customer view has no window name while waiting`.
  - `display view maps calling numbers to window names` — two called tickets at A and B → `windows` `{1:"A",2:"B"}`; no windows → `windows` undefined.
  - `setWindows refuses growing past the saved limit` — limit 1 (default), two windows → `upgrade:true`.
  - `pushPayload names the window` — EN and FIL bodies with and without customer name and queue name (exact strings above).
  - In `test/i18n.test.ts`: `alertBody without a window keeps today's words` (existing strings unchanged).
- [ ] **Step 2:** `node --test test/queue-core.test.ts test/i18n.test.ts` → new tests FAIL.
- [ ] **Step 3:** Implement the interfaces above. Old saved tickets without `window`/`windowName` read as null (constructor default, like `alert`).
- [ ] **Step 4:** `node --test test/queue-core.test.ts test/i18n.test.ts` → PASS; `npm test` → all PASS.
- [ ] **Step 5:** Commit `feat(windows): Notify calls to a window; customer view, staff list, TV and alert carry its name`.

---

### Task 3: Durable Object, Worker and activity log

**Files:**
- Modify: `src/queue-do.ts` (buzz route reads body; new `POST /api/windows`; header → `setWindowLimit`; `staffState`
  adds `windows` (all), `activeWindows`, `windowLimit`; `events.place` column; `#log` takes `place`)
- Modify: `src/index.ts` (`queueRoute`: drop any incoming `WINDOWS_HEADER`, set it from `access.limits.windows` when `access` is known)
- Modify: `src/access.ts` (`/api/windows` POST = owner)
- Modify: `src/activity.ts` (`LogEvent.place?: string`; `toRows` writes `what` as `"Notified · Room 3"` when place is set)
- Modify: `src/app-api.ts` (`/internal/log` rows pass `place` through to `toRows`)
- Test: `test/access.test.ts`, `test/activity.test.ts`

**Interfaces:**
- Consumes: Task 1 `WINDOWS_HEADER`, `parseLimitHeader`; Task 2 `setWindows`, `setWindowLimit`, `act(..., { window })`.
- Produces:
  - `POST /q/<slug>/api/windows` body `{ windows: { id?: string; name: string }[] }` → `200 { ok:true, windows }`;
    `400 { error }`; `402 { error:"upgrade", message }` when `upgrade` (message: `"Your plan has {n} window(s) per counter. More windows come with {Pro|Max}."`).
  - `POST /q/<slug>/api/buzz/<id>` body optional `{ window: string }`; refusal `409 { ok:false, error:"window", message:"Pick your window again." }`.
  - Staff state (WebSocket and `/api/state`): `windows`, `activeWindows`, `windowLimit`.
  - `events` table column `place TEXT NOT NULL DEFAULT ''`, added with `ALTER TABLE` when `PRAGMA table_info(events)` lacks it.

- [ ] **Step 1: Write failing tests:**
  - `test/access.test.ts`: `/api/windows POST needs the owner` (staff refused, owner allowed), using the file's existing helpers.
  - `test/activity.test.ts`: `toRows adds the window to Notify rows` — `{kind:"notify", place:"Room 3"}` → `what === "Notified · Room 3"`; no place → `"Notified"`.
- [ ] **Step 2:** `node --test test/access.test.ts test/activity.test.ts` → FAIL.
- [ ] **Step 3:** Implement. On every request the DO calls `setWindowLimit(parseLimitHeader(header))` when the header parses, before handling. The Worker deletes an incoming header the same way it does `ADMIN_HEADER`. Settings changes from `/api/windows` log a `"settings"` event; Notify logs `place = ticket.windowName ?? ""`. After `setWindows` succeeds: save, broadcast staff (also refreshes the TV), notify customers.
- [ ] **Step 4:** `npm test` → PASS; `npm run check` → PASS.
- [ ] **Step 5:** Commit `feat(windows): windows API, plan limit from the Worker, window in the activity log`.

---

### Task 4: Staff page (picker, Notify, Send to…, Settings card)

**Files:**
- Modify: `src/pages/staff.html`

**Interfaces:**
- Consumes: Task 3 staff state fields and APIs.
- Produces: `localStorage` key `aqWindow:` + `BASE` holding this device's window id.

Behaviour (all hidden while `activeWindows.length <= 1`):
- Counter tab title row: a button "This device: {name}" opening the picker. Picker = small dialog "Which window is this
  device?" with one button per active window. It opens by itself on first Notify when nothing valid is saved.
- Notify sends `{ window: <saved id> }`. A 409 `error:"window"` clears the saved id, shows "Pick your window again."
  and opens the picker.
- Status cell for buzzing/coming/noshow tickets with a `windowName`: "Notified · {name}" (same for On the way, No show).
- "Send to…" button on buzzing/coming rows: opens the same picker titled "Send #{num} to…", excluding the ticket's current window; picking one calls buzz with that window.
- Kiosk bar `kName` shows "{counter} · {window}".
- Settings tab (owner only, `CAN_MANAGE`): new card "Windows" listing windows with Rename, ↑, ↓, Remove, and
  "+ Add window" (default name "Window {n}"). Saves the whole list to `/api/windows`. Header shows "{plan}: up to {limit}".
  On Free, or a 402: text "1 window. More windows come with Pro." plus the existing upgrade opener
  (new `UPGRADES.windows` entry: plan pro, kick "Windows", title "Serve one line from several windows.", body "Pro gives each counter up to 5 windows. The customer's phone and the TV say which window to go to.", hl "Up to 5 windows per counter").
- Plan tick lists in this file (`PLANS_INFO`, plan tab ticks): add "Up to 5 windows per counter" (Pro), "Up to 10 windows per counter" (Max).
- Every new button goes through `data-click` + `ACTIONS`; names are escaped with the page's existing `esc`.

- [ ] **Step 1:** Build the Settings card; run `npm run dev`, set a Pro shop with the admin's "give free time", add 3 windows (one named `<b>Room</b>`), reload: list persists, name shows as text.
- [ ] **Step 2:** Build picker, Notify body, 409 handling, status label, Send to…, kiosk label.
- [ ] **Step 3:** `node --test test/pages-csp.test.ts` → PASS.
- [ ] **Step 4:** Manual check in two browser profiles on windows A and B: Notify from A, Send to B, remove B in Settings, Notify from the B device → "Pick your window again."
- [ ] **Step 5:** Commit `feat(windows): staff picks its window; Notify and Send to… name it; owner manages windows`.

---

### Task 5: Customer ticket and TV

**Files:**
- Modify: `src/pages/customer.html` (`WORDS.en` / `WORDS.fil`, ready view)
- Modify: `src/pages/display.html` (`WORDS`, calling tiles, header line)
- Test: `test/page-words.test.ts` (existing check must still pass)

Copy (exact):
- Customer `goTo`: EN `"Go to {w}."`, FIL `"Pumunta sa {w}."` — shown in `#readySub` instead of `comeCounter` when `view.windowName` is set (still `talkStaff` when time is up).
- Display `goShown`: EN `"Go where it says next to your number"`, FIL `"Pumunta sa nakasulat sa tabi ng number mo"` — replaces `comeCounter` when `v.windows` is present.
- Display tile: window name under the number, escaped; when `names` are on too, both show (name first line, window second).

- [ ] **Step 1:** Implement both pages; `{w}` filled with `textContent` (no HTML).
- [ ] **Step 2:** `npm test` → PASS (incl. `page-words`, `pages-csp`).
- [ ] **Step 3:** `npm run dev` + `npm run browser-check` → PASS. Screenshot at 390×844 the ready screen with "Go to Room 3." and the display with two windows (`google-chrome --headless=new --window-size=390,844 --virtual-time-budget=4000 --screenshot=<png> <url>`; display at 1920×1080).
- [ ] **Step 4:** Commit `feat(windows): ticket and TV say which window`.

---

### Task 6: Plan texts, backlog, full checks

**Files:**
- Modify: `src/pages/home.html` (Pro card line 324 "Up to 5 counters, still 1 QR code" → "Up to 5 counters" plus a new line "Up to 5 windows per counter, still 1 QR code"; Max card adds "Up to 10 windows per counter")
- Modify: `src/pages/app.html` (plan picker lists ~line 246/248: add the same window lines)
- Modify: `docs/BACKLOG.md` (D8 part 2: windows done in this PR; "one QR where the customer picks a service" still open; update "Last updated")
- Test: `test/seo.test.ts` — add `home plan cards list windows per counter` asserting both new strings are in `home.html`.

- [ ] **Step 1:** Add the test; `node --test test/seo.test.ts` → FAIL.
- [ ] **Step 2:** Edit the pages and backlog.
- [ ] **Step 3:** `npm test`, `npm run check` → PASS; with `npm run dev` running: `npm run smoke`, `npm run browser-check` → PASS.
- [ ] **Step 4:** Commit `docs(windows): plan cards and backlog`.
