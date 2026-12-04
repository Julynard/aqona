# Promos: the shop's promo posters on the ticket and the TV

Date: 2026-12-05. Status: design, not built.
Mockups: design canvas, page "Menu" (https://claude.ai/artifact/2URSZfKR8EaeST3cVSsRSB#page-03174c151310):
Promo-Ticket, Promo-TV, Promo-Owner. Tested with three real shop posters on page "Promo test"
(https://claude.ai/artifact/2URSZfKR8EaeST3cVSsRSB#page-33d7b986a19f): Promo-Real-Ticket, Promo-Real-TV.
Builds on the menu feature (spec `2026-11-30-menu-design.md`, PR #60) and its clean-up (PR #61).

## Intent
Shops already make promo posters for Facebook and Instagram ("Buy 1 Take 1", "3 for ₱125 until Dec 30").
Customers waiting with an Aqona ticket open, and people looking at the TV by the counter, are the best
audience a shop has: they are standing at the shop, about to pay. Showing the shop's own promos there is
something disc pagers can't do (positioning point 5, "waiting-screen space"), and it is the first thing
that makes Pro worth more than Free to a small shop: 1 promo on Free, up to 3 on Pro and Max.

## Goals
- An owner can put up a promo in under a minute by uploading the poster they already posted on Facebook.
- A customer on the Take a number page or waiting with a ticket sees the shop's promos, one at a time, and can
  tap one to see it full size.
- The TV display screen shows the promos in its own column, without making ticket numbers harder to read.
- Free shops get 1 promo; Pro and Max get up to 3. Hitting the limit on Free shows what Pro adds.

## Non-goals (not now)
- Typed promos (title, price, dates as text). Promos are photos only.
- Start/end dates or schedules: the owner deletes a promo when it ends.
- A different set of promos per counter (one set per shop; the per-counter TV switch only hides them).
- Click-through links, coupons, codes, or tracking who looked at a promo.
- Ads from anyone other than the shop itself.
- Promos on the ready, "on the way", no-show and done screens.

## Anti-goals (a failure even if it works)
- A customer misses their turn, or reads their place in line wrongly, because of a promo.
- Ticket numbers on the TV or the customer's place in line become hard to read. (Smaller is allowed when
  promos show; see Decided with the owner.)
- Promos make the customer page slow on mobile data, or cost a lot of the free plan's 100,000 Worker
  requests a day.
- A promo poster used to collect payments ("scan this QR to pay").
- A shop that downgrades loses promos it uploaded.
- Collecting anything about customers.

## Constraints
- Same as the menu: Cloudflare free plan, no new paid services; R2 bucket `aqona-logos` (`LOGOS` binding)
  already exists; D1 migrations are NOT run by the deploy (apply 0012 to the remote D1 first, owner's say,
  then merge, then check `/healthz` and a `/q/<slug>` page); strict script policy (`ACTIONS` allowlists,
  `test/pages-csp.test.ts`); customer page and TV words in English and Taglish (`WORDS`,
  `test/page-words.test.ts`); page scripts dependency-free (the QR checker loads only on the owner page, as
  for the menu).
- Plan comes from `shopAccess()` (`src/periods.ts`), never from `organization.plan`.
- Merge PR #61 first: this work changes `src/menu.ts`, which PR #61 also changes.

## Approaches considered
1. **Promos in `menu_photo` with a `kind` column.** Least new code, but every query must filter by kind;
   one forgotten filter puts promos in the menu or counts them against its 10-photo limit, and nothing would
   show the bug. Dropped.
2. **Own `promo_photo` table, shared photo-list code (chosen by the owner).** Migration 0012 adds a table
   shaped like `menu_photo`. The list/add/order/remove functions in `src/menu.ts` become one shared module
   used by both, with the table, key prefix and limit passed in. Menu and promos can't leak into each other.
3. **Copy `menu.ts` into `promos.ts`.** Doesn't touch the menu code, but two copies of the same upload and
   ordering logic, so every later fix is made twice. Dropped.

## Decided with the owner
- Promos are **photos** (the shop's own posters), not typed text, reusing the menu photo code: upload,
  shrink on the owner's device, QR-code refusal, order, delete.
- **1 promo on Free, up to 3 on Pro and Max.**
- Any size accepted, **never cropped**. Owner hint: "Use the poster you posted on Facebook or Instagram.
  Square or tall works best." (Real posters tested: two near-square 1200×1312, one tall 1024×1536; all looked
  right. Wide images are accepted but show smallest on the TV.)
- The mockups are the look ("looks good", including the real-poster test).
- Storage: approach 2 above.
- **TV with promos follows the mockup** (decided 2026-12-05): three columns about 1.3 / 1 / 0.8, "Now calling"
  numbers about 112 px at 1920 wide (today about 160 px; ~5–6 cm tall on a 43-inch TV), scaled with the
  screen like today (vw units). Only when the shop has at least one promo and the counter's switch is on;
  otherwise today's two-column layout and sizes, unchanged. Where the Wi-Fi box goes in the three-column
  layout is the builder's call (it must stay readable and scannable).
- **Phone ticket shrinks only when promos show** (decided 2026-12-05): with at least one promo, the waiting
  ticket is resized (place number about 150 px, the rest in proportion, as Promo-Real-Ticket) so the promo
  card is visible without scrolling on a 390×844 phone. Without promos, today's ticket (250 px, 180 px on
  short screens) is unchanged. Short screens (under 700 px tall) get a proportionally smaller number too.

## Builder's calls (stated in the brainstorm, not objected to; owner can still overrule)
- One set of promos per **shop** (workspace), like the menu; every counter shows it.
- **Owner only** edits them: sidebar **Manage › Promos** (`/q/<slug>/staff#promos`), next to Menu. Staff
  don't see it.
- **Phone**: a promo card under the ticket on the **join and waiting** screens only. It shows one promo, the
  next every **8 s**, with dots for which one. Tapping it opens the poster full screen (Previous, Next promo,
  Close). While it's open the card stops changing. The ticket alert still wins: when the ticket is called,
  the promo viewer closes by itself, like the menu viewer.
- **TV**: a third column, the promo shown whole on a blurred copy of itself, next promo about every **10 s**.
  The "Now calling" tiles stay as wide as the approved mockup. Per counter switch in Display screen settings:
  **"Show promos on this screen"**, on by default. No promos, or switch off: the TV keeps today's two-column
  layout.
- **Downgrade**: every promo is kept. Customers and the TV see only the **first one** (by the owner's order).
  The owner page says "2 promos are paused. Pro shows up to 3." and the owner can still reorder (to choose which
  one shows) and delete. Adding is blocked while at or over the plan's limit.

## Builder's calls (made while writing this)
- **Small copy for the phone card.** The phone card is 146 px; the full poster is ~200–500 KB. At upload the
  owner's browser also makes a small copy (longest side about 480 px, aim under 60 KB) and both are stored.
  The card uses the small copy; the full-screen viewer and the TV use the full one. So a customer who never taps a promo downloads only small copies.
- **Only shown images are downloaded.** The phone loads the current promo's small copy, and the next one
  shortly before it rotates in, not all of them up front. Each image is one Worker request the first time a
  phone shows it (then cached by the browser for a year: keys never change). Worst case 3 extra requests per
  customer; a 300-customer day is under 1,000 requests.
- **The TV re-reads the promo list every 15 minutes** (a small public JSON route), so a promo added or deleted
  during the day reaches a TV that stays open all day. 96 requests a day per TV. The list is also embedded in
  the page when it loads.
- **Card placement on the phone**: after the "Alert me even if my phone is locked" button and the iPhone
  tip, never above them. Those show only until lock-screen alerts are on, so once alerts work the card moves
  up by itself; not missing your turn comes first. The "See the menu" button stays where it is, below the card.
- **Pay-at-the-counter line** in the phone's full-screen promo viewer, the same words as the menu's warning,
  both languages.
- Promo files: same R2 bucket, keys `promo/<workspaceId>/<24 hex>.<ext>`, served at `/promo/<key rest>` with the
  menu's rules (strict key regex, immutable cache, 404 when the shop is turned off except for a super-admin,
  `private, no-store` on those answers). Account deletion removes promo files too.
- Free owner at 1 promo: the Add tile becomes "Up to 3 promos with Pro" and opens the existing upgrade modal
  (same as other Pro items).

## Design

### Data
Migration `migrations/0012_promos.sql`:

```sql
-- A shop's promo posters (Free 1, Pro and Max up to 3; extra ones are kept but not shown after a downgrade).
-- Images in the LOGOS R2 bucket under promo/: the full poster and a small copy for the phone card.
create table "promo_photo" (
  "id" text not null primary key,
  "workspace_id" text not null references "organization" ("id") on delete cascade,
  "key" text not null,
  "thumb_key" text not null,
  "position" integer not null,
  "width" integer not null,
  "height" integer not null,
  "created_at" integer not null
);
create index "promo_photo_workspace" on "promo_photo" ("workspace_id", "position");
```

### Shared photo-list code
`src/menu.ts`'s storage functions (list, add with an in-statement count limit, set order, remove and close
the gap, key making and checking, order validation, size checks) move into one module that takes a small
description of the list: table name, R2 key prefix, and the limit for this call. Menu passes 10; promos pass
the plan's limit (1 or 3). The menu's behaviour and tests stay the same (PR #61's rules included: new photo
always last, one change at a time). Plan limit lives next to the others in `src/plans.ts`
(e.g. `promos: 1 | 3`).

### Owner API (`src/app-api.ts`, owner only, 403 otherwise)
Mirrors the menu API under `/api/app/promos…`: `GET` list (with `limit` and `paused` count),
`PUT /api/app/promos/photo` (body = the full image; the small copy uploaded with it — exact shape left to the
builder: two requests, or one multipart body), `PUT /api/app/promos/order`, `DELETE /api/app/promos/photo/<id>`.
Same type/size/empty checks as the menu. At or over the plan limit → 409 with a message naming the limit and,
on Free, that Pro allows 3. Deleting removes both R2 objects.

### Customer page (`src/pages/customer.html`, `src/index.ts`)
- A `PROMOS` placeholder next to `MENU`: `[{ url, thumbUrl, width, height }]`, already cut to the plan's limit
  (first N by position). Empty → no card.
- Card and full-screen viewer as in Promo-Real-Ticket. New words in both languages: "Promo", "Today at {shop}",
  "Tap to see it bigger", "Promo {i} of {n}", "Next promo", "Previous", "Close", the pay line, an image-failed
  line.
- Viewer keyboard rules as the menu viewer (focus in, Escape closes, focus back to the card).

### TV display (`src/pages/display.html`, `src/index.ts`, `src/queue-core.ts`)
- New counter setting `displayPromos: boolean` (default `true`) beside `displayOn` / `displayNames` /
  `displayQr`, edited on the Display screen tab, and sent to the screen with the other display settings.
- `PROMOS` embedded in the page; a public `GET /q/<slug>/api/promos` (or similar) returns the same list for
  the 15-minute refresh. It needs no queue wake-up (D1 only).
- Third column per Promo-Real-TV when there is at least one promo and the switch is on.

### Owner page (`src/pages/staff.html`)
- Sidebar **Promos** under Manage, owner only, tab `#promos`, as in Promo-Owner: "{n} of {limit}", the grid
  (reorder, delete), the Add tile, the size hint above, the QR-code refusal, the paused notice after a
  downgrade, the Free upsell. English only.

## Tests
- Unit: shared photo-list module with both configurations (menu 10; promos 1 and 3); promo limit by plan;
  only the first N reach the customer list after a downgrade; key regex for `promo/`; owner-only (staff and
  outsiders 403); menu tests still pass unchanged.
- `test/page-words.test.ts` / `test/pages-csp.test.ts` pass with the new words and actions.
- Smoke: owner uploads 1 promo on Free (2nd → 409), switches to Pro via the admin tools and uploads 2 more,
  reorders, deletes; join page shows the card only with promos; `/promo/<key>` serves and 404s after the shop
  is turned off; TV promo JSON route returns the list; staff gets 403.
- Browser check: join and ticket pages with promos (card, open viewer), display page with promos, no blocked
  scripts or errors.

## Rollout
1. PR #61 merged; this branch rebased on `main`.
2. Apply migration 0012 to the remote D1 (owner runs `npm run db:migrate`), then merge.
3. After the deploy: `/healthz`, a `/q/<slug>` page, `/q/<slug>/display`, and the owner uploading one promo.
4. Backlog: mark promos done; note "admin removes one promo" next to the menu's same item.

## Left to the builder
- Function, module and placeholder names; how the shared module is shaped.
- How the small copy is made and sent (canvas `toBlob`, one or two requests), its exact size and quality.
- Exact Taglish wording (everyday counter Taglish, like the rest of the customer page).
- TV column timing between 8 and 12 s, transition style (a short cross-fade is fine; nothing flashy).
- Owner page progress and error wording.
