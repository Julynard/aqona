# Menu photos: customers browse the menu while they wait

Date: 2026-11-30. Status: design, not built.
Mockups: design canvas, page "Menu" (https://claude.ai/artifact/2URSZfKR8EaeST3cVSsRSB#page-03174c151310):
Menu-Join, Menu-Ticket, Menu-Viewer, Menu-Owner.

## Intent
A selling point to win shops. Customers already scan the counter QR and then stand around waiting with the
ticket open. Letting them browse the shop's menu in that time is something disc pagers can't do, and it lets a
milk tea or food stall drop (or back up) a printed menu board. The owner uploads photos of the menu they
already have (a phone photo of the board, a Canva design); no typing items.

## Goals
- An owner can put up to 10 menu photos online in a minute, from a phone or a computer.
- A customer can open the menu from the Take a number page and from their waiting ticket, swipe through the
  photos, zoom in, and get back to the ticket.
- A customer looking at the menu never misses being called.
- Every plan gets it, Free included.

## Non-goals (not now)
- Ordering, a cart, or paying in the app. If ordering ever comes, it will be a typed item list added beside the
  photos, not instead of them (the photos have no item or price data to order from).
- A typed item list, prices as data, "sold out" switches.
- The menu on the TV display screen.
- A separate menu-only QR code (table menus).
- A different menu per counter.
- Gating the menu or the photo count by plan.

## Anti-goals (a failure even if it works)
- A customer misses their turn because the menu was covering the ticket or the alert.
- The menu eats the free plan's daily request budget (100,000 Worker requests a day for the whole account):
  customers who never open the menu must cost nothing extra.
- Big phone photos making the page slow on mobile data.
- Our domain serving images from a shop that was turned off for abuse.
- Collecting anything about customers (no change to the privacy promise).

## Constraints
- Cloudflare free plan; no new paid services (backlog rule: no new costs until Aqona earns money). R2 is
  already in use for logos (`LOGOS` binding, bucket `aqona-logos`).
- Merging to `main` deploys the live site without D1 migrations: run the new migration on the remote D1 first
  (`npm run db:migrate`, owner's say), then merge, then check `/healthz` and a `/q/<slug>` page.
- Strict script policy: no inline handlers; every new button/field goes through the page's `ACTIONS`
  allowlist (`data-click` / `data-change` / …), enforced by `test/pages-csp.test.ts`.
- Customer pages are in English and Taglish: every new customer-facing line needs both, in the page's
  `WORDS` (enforced by `test/page-words.test.ts`); no English left on a Taglish screen.
- Page scripts stay dependency-free.

## Approaches considered
1. **Store the photos ourselves, like the logo (chosen).** Files in R2, one D1 row per photo, owner-only API,
   the photo list embedded in the customer page, files downloaded only when the menu is opened. Reuses the
   proven logo pattern; the menu shows inside Aqona so the ticket bar and the alert stay in control. Needs one
   D1 migration.
2. Owner pastes a link to a menu hosted elsewhere (Facebook, Canva, Drive). Almost nothing to build, but the
   customer leaves the ticket page, links break or go private, and we'd be linking out from our domain (an open
   abuse risk). Dropped: it doesn't deliver "browse while the ticket stays in view".
3. Photos in each counter's Durable Object. The menu belongs to the shop, so a two-counter shop would store it
   twice, and every photo view would wake the queue. Dropped.

## Decided with the owner
- Purpose: selling point; customers browse while waiting.
- Photos, not typed items. Up to **10 photos per shop**, on **every plan** (Free too).
- The owner reorders by **dragging** photos (mockup Menu-Owner).
- No ordering now; keep a later "pick items, pay at the counter" step possible.
- The four canvas mockups are the look ("it's good").
- **Pay-at-the-counter warning** on the menu viewer, both languages. Customers do pay by GCash, but at the
  counter (the shop's own GCash there), never from our page. Mockup wording: "**Pay at the counter only**, in
  cash or the shop's GCash there. Never send money from this page."
- **Menu photos can't contain a QR code.** This blocks the "scan to pay here" scam (a fake shop's menu with its
  own GCash QR). Owner page hint: "Photos with a QR code in them can't be added, so no one can use a menu to
  collect payments: customers pay at your counter."
- Business names stay **not unique** (shops share names; first-come names would let anyone hold a brand).

## Builder's calls (made during the brainstorm; owner can still overrule)
- Bad photos: the admin's tool is the existing **shop switch-off**. Removing one photo from `/admin` without
  turning the shop off is **backlog** (worth it once there are paying shops, where a switch-off stops a real
  queue).
- One menu per **shop** (workspace); every counter of the shop shows it.
- **Owner only** edits it. Staff don't see the Menu item (same as Settings and Team).
- Where the owner edits it: the counter page sidebar, under **Manage › Menu** (`/q/<slug>/staff#menu`), next to
  Team and Settings. It edits the shop's menu, whichever counter page it's opened from.
- Where customers see it: a **"See the menu"** button on the Take a number page (below "Take a number") and
  under the waiting ticket. Only on the **join and waiting** screens, not on ready, "on the way", no-show or
  done: once called, the customer should go to the counter, not browse.
- No photos → no button, anywhere.
- The menu opens **inside the same page** as a full-screen viewer (not a new page or tab), so the WebSocket,
  alerts, wake lock and polling keep running.
- The viewer shows one photo at a time, swipe or arrows between them, "photo 2 of 4", pinch/tap to zoom, a
  close button, and a ticket bar at the bottom (number, place in line, wait, "My ticket") when the customer has
  a ticket. On the join page (no ticket yet) the bar is replaced by a "Take a number" button that closes the
  viewer.
- When the ticket is called (buzzing), the viewer **closes by itself** and the normal ready screen, sound,
  vibration and flash take over.
- Drag to reorder must work with **touch** (owners will use phones), not only mouse: pointer events, not
  the HTML drag-and-drop API. The left/right arrow buttons stay for keyboard users and as a fallback.
- Photos are shrunk **on the owner's device** before upload: longest side 1600 px, WebP (JPEG where the browser
  can't make WebP), aiming under 500 KB.

## Design

### Data
Migration `migrations/0011_menu.sql`:

```sql
-- A shop's menu photos (every plan, up to 10). The images are in the LOGOS R2 bucket under menu/.
create table "menu_photo" (
  "id" text not null primary key,            -- random, 12 hex
  "workspace_id" text not null references "organization" ("id") on delete cascade,
  "key" text not null,                       -- R2 key: menu/<workspaceId>/<24 hex>.<webp|jpg|png>
  "position" integer not null,               -- 0-based order customers see
  "width" integer not null,
  "height" integer not null,
  "created_at" integer not null
);
create index "menu_photo_workspace" on "menu_photo" ("workspace_id", "position");
```

`width`/`height` let the viewer reserve the right space before the image arrives (no jumping).

### Storage and serving
- Same R2 bucket as logos (`LOGOS`), keys under `menu/`. No new binding, no `wrangler.jsonc` change.
- Route `GET /menu/<workspaceId>/<24 hex>.<ext>` (strict key regex, like `LOGO_KEY`). Headers like the logo
  route: content type from R2 metadata, `Cache-Control: public, max-age=31536000, immutable`, `nosniff`.
  Each upload gets a new random key, so the long cache is safe.
- If the shop is turned off (`shop_block` row for the workspace id in the key), answer 404, except to a
  super-admin (`isAdminViewer`), who can still open a turned-off shop's pages and must see what they acted on.
  Those answers use `Cache-Control: private, no-store` so a turned-off shop's photo never sits in a shared cache.
  One D1 lookup per photo request is fine (D1's free read allowance is far above this).
- QR check: done **in the owner's browser**, on the shrunk image, before upload; a photo with a QR code is
  refused with "This photo has a QR code. Menu photos can't have QR codes, so no one can use a menu to collect
  payments." The server can't do it on the free plan: Workers Free allows about 10 ms of CPU per request, too
  little to decode a 1600 px photo and scan it, and Workers have no built-in image decoder. So a determined
  person calling the API directly could skip it; the warning line and the shop switch-off cover that. The
  detector: `BarcodeDetector` where the browser has it, else html5-qrcode 2.3.8 from cdnjs (it bundles the
  ZXing reader and needs no Web Worker, which the page's `worker-src 'self'` would block; jsQR isn't on cdnjs),
  loaded only when the owner adds photos, with an `integrity` hash. It must catch a QR photographed on a printed
  sign, not only a clean digital one.
- Reports: a fake "pay here" QR posing as a menu is covered by the existing report reason "It's fake or a scam"
  (`REPORT_REASONS.fake`); no new reason.
- Storage (builder's call): no overall limit. 10 photos × ~500 KB ≈ 5 MB per shop at most; R2's free storage
  (10 GB a month when checked; confirm current limits) covers about 2,000 full menus. Watch R2 usage in the
  Cloudflare dashboard; add a limit only if it nears the free amount.

### Owner API (`src/app-api.ts`, owner only via `allows("owner", roleIn(...))`, 403 otherwise)
- `GET /api/app/menu?workspaceId=…` → `{ photos: [{ id, url, width, height }] }` in order.
- `PUT /api/app/menu/photo?workspaceId=…&w=…&h=…` with the image as the body (like the logo upload, handled
  before the JSON body is read). PNG/JPEG/WebP only (415 otherwise); empty → 400; over **700 KB** → 413
  (the client aims for 500 KB; the server cap leaves room). 11th photo → 409 "Up to 10 photos." The count check
  and the insert happen in one statement (`insert … select … where (select count(*) …) < 10`) so two uploads at
  once can't make 11; if the insert didn't happen, delete the R2 object just written. New photo goes last.
- `PUT /api/app/menu/order` `{ workspaceId, ids: [...] }`: `ids` must be exactly the shop's current photo ids
  (same set, no repeats), else 409 "The menu changed. Reload." Positions rewritten in one D1 batch.
- `DELETE /api/app/menu/photo/<id>?workspaceId=…`: deletes the row, then the R2 object; positions closed up.
- Account deletion (`/api/app/account` delete, the loop over owned workspaces) also deletes each owned
  workspace's menu files from R2 (rows go with the workspace by cascade).

### Customer page (`src/index.ts`, `src/pages/customer.html`)
- On `/q/<slug>/join` and `/q/<slug>/t/<id>`, read the shop's photos (one D1 query, next to `brand()`) and fill a
  `MENU` placeholder with `safeJson([{ url, width, height }])`. Empty list = no button.
- The page sets image `src` only when the viewer opens (photo 1 first, its neighbours next), so a customer who
  never opens the menu downloads nothing and costs no extra requests.
- New words in both languages (`WORDS.en` / `WORDS.fil`): "See the menu", "See the menu while you wait",
  "{n} photos", "Menu", the pay-at-the-counter warning, "photo {i} of {n}", "Close menu", "Previous photo", "Next photo", "Swipe for more ·
  pinch to zoom", "My ticket", "Take a number" (already exists), and an image-failed line.
- Zoom: `customer.html` sets `user-scalable=no`, so the phone's own pinch-zoom is off. The viewer does its own
  zoom (at least tap or double-tap to zoom in and drag to look around; pinch if it's simple), and the hint text
  matches what was built.
- A photo that fails to load shows a short "Couldn't load this photo" message in its place; the rest still work.
- The viewer is reachable by keyboard (focus moves into it, Escape closes it, focus returns to the button).

### Owner page (`src/pages/staff.html`)
- New sidebar item **Menu** under Manage, owner only (hidden for staff like Team/Settings), tab `#menu`.
- Content as in mockup Menu-Owner: title, one-line explanation, "Add photos" (file input, `multiple`,
  `accept="image/png,image/jpeg,image/webp"`), "{n} of 10", the photo grid (number badge, drag grip, move
  earlier / later, Delete), an "Add a photo" tile while under 10, the empty state "No menu yet", and the
  file-type/size hint.
- Several files picked at once upload one after another with progress; files beyond 10 are skipped with a
  message saying how many were left out.
- Delete asks first. The Aqona modal is still design-only, so use `confirm()` like the rest of the counter page.
- Reorder saves when the photo is dropped (or an arrow is pressed); on a 409 the list reloads.
- English only (staff pages stay English).

## Tests
- Owner page: a photo with a QR code is refused (smoke or browser check with a test image holding a QR).
- Unit: key regex; upload checks (type, empty, size); the 10-photo limit; order validation (same set, no
  repeats, unknown id); owner-only (staff and outsiders get 403).
- `test/page-words.test.ts` / `test/pages-csp.test.ts` pass with the new words and actions.
- Smoke (`npm run smoke`): owner uploads 2 photos, reorders, deletes one; customer join page shows "See the
  menu" only when photos exist; `/menu/<key>` serves the image and 404s after the shop is turned off; staff
  member gets 403 on the menu API.
- Browser check (`npm run browser-check`): open the viewer on the join page and the ticket page, no blocked
  scripts or errors.

## Rollout
1. Merge only after migration 0011 is applied to the remote D1 (owner runs `npm run db:migrate`).
2. After the deploy: `/healthz`, a `/q/<slug>` page, and an owner uploading one photo on the live site.
3. Backlog: add "admin removes one menu photo" (see Builder's calls), and add the menu under section D (Trust and reach) or A as a pilot selling point, marked done when shipped.

## Left to the builder
- Exact file split (e.g. `src/menu.ts` for rules and storage), names of functions and placeholders.
- How swipe and zoom are done in the viewer (CSS scroll-snap, tap-to-zoom, pinch), within the mockup's look and
  the zoom rule above.
- The image-shrinking code (canvas → `toBlob`) and the quality steps used to get under the size.
- The exact Taglish wording (everyday counter Taglish, like the rest of the customer page).
- Progress and error wording on the owner page.
