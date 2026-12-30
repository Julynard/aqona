# Aqona backlog

Last updated: 2026-12-30.

Rule for now: **no new costs until Aqona earns money.** No domain and no paid services yet. Use free tiers and
free options first. PayMongo (no monthly fee, a fee on each payment) comes in section B.

Status: `[ ]` to do · `[~]` in progress · `[x]` done · `(owner)` = a task only the owner can do.

## A. Ready for pilot shops (all free)

- [ ] **A1. Test lock-screen alerts on real phones** (owner). This is the core promise and hasn't been checked
  on real devices yet.
  - Android (Chrome): take a number → lock the phone → staff tap Notify → the alert shows on the lock screen
    and the phone vibrates.
  - iPhone (Safari): take a number → Share → Add to Home Screen → open it from the Home Screen → allow
    notifications → lock the phone → staff tap Notify → the alert shows.
  - Also try: the screen left on (the page flashes and beeps), and the phone on mobile data instead of Wi-Fi.
  - 2026-12-06, Android 16 (Xiaomi, Chrome): the alert arrives with the tab closed and Chrome closed; one sound
    per Notify (a closed page can't keep ringing). The blank alert icon was fixed in #63. iPhone not tested yet.
  - After the test, check the Worker logs for "push address refused" and add any missing push hosts.
  - Menu photos (D4): upload one phone photo on the live site (Manage › Menu), then open the shop's page on a phone
    and tap See the menu. A photo of a printed QR code must be refused on an iPhone and on an Android phone. A portrait
    phone photo must come out upright. Take screenshots of the menu viewer (zoomed and not) and the Menu page.
- [x] **A2. Real `VAPID_SUBJECT`.** It is still `mailto:test@example.com`, and push services (Apple especially)
  may refuse alerts. Use the site address (`https:`). This needs no email and no domain.
- [x] **A3. Sign-in on the live site.** Owner decided (2026-11-28): keep email codes on. They aren't emailed yet
  (no email service); until email sending exists, an owner who picks "Email me a code" needs the code passed on
  by hand. Revisit with email sending.
- [x] **A4. `/healthz`.** One address that checks the database and one queue, for a free uptime monitor
  (one check a minute ≈ 1,400 requests a day).
- [x] **A5. When an alert doesn't arrive (staff side only).** After Notify, the Phone column shows "Sending
  alert…", "Alert sent" or "Alert failed". When nothing can reach the phone (page closed and the alert failed or
  alerts are off), the customer's row says "Can't reach phone. Call #N." Owner decided: the customer page stays
  as it is.
- [ ] **A6. Account safety** (owner). Turn on 2FA for the Cloudflare account and every super-admin Google account.
- [x] **A7. Safe deploys.** The Workers Builds deploy command for `main` is now `npm run deploy` (2026-12-13), so
  database migrations run before every deploy; a failed migration stops the deploy. Checked with a rebuild of `main`.
- [x] **A8. Free plan: 300 tickets a day.** A nudge, not a wall (#57): customers keep getting numbers (up to the
  999-a-day cap); the owner and staff see the count and an upgrade nudge past 300.
- [x] **A9. Dead counters.** A counter whose queue setup failed was kept, and every page for it said "doesn't exist"
  (seen on `jls-shop`, made 2026-11-20). Now a failed setup removes the counter again; a shop left with no counter
  sets one up again from Home; old queue links get a real not-found page (staff links point to the dashboard).
- [x] **A10. Ready for crowds.** 60 joins a minute per counter and IP (was 10, which refused real customers on one
  Wi-Fi); customer pages keep a shop's plan, look, menu and promos for 30 s instead of asking the database each time;
  double taps and two payments at once can't pass a limit or record something twice; tests run on GitHub for every PR.
- [x] **A11. Scale check** (2026-12-30). A full counter's phones reconnecting (every deploy) sent each staff screen about
  170 MB; now under 2 MB. The activity log no longer reads a whole year of events, slow lookups have indexes (migration
  0014), expired sign-ins are deleted hourly, and the "pick a counter" page is kept 10 s.
- [ ] **A12. Growing past the free plan.** In the order the limits are reached (Cloudflare's limits as of 2026-12-30):
  1. Free plan: 100,000 database rows written a day in the queues. A join writes 6 (measured) and a whole visit about 24
     (worked out), so about 4,000 customers a day over all shops. 100,000 requests a day comes next. Past either, new
     customers are refused until 00:00 UTC. Workers Paid ($5 a month) lifts both.
  2. Our own domain with a rate-limit rule, so one script can't use up the requests.
  3. The admin's shop list loads every shop: needs pages and a search before a few thousand shops.
  4. One accounts database (D1) handles one query at a time, about 1,000 a second at best, and 10 GB. Every staff tap
     reads it about 6 times. Before that: keep a staff member's access for a few seconds, then split shops over
     several databases. The queues already split by themselves (one object per counter).

## B. Ready to take money

- [x] **B1. Plan end dates.** Paid time has start and end dates, 7 days of grace, reminders from 7 days before (#51).
- [x] **B2. Downgrade rules.** After grace: oldest counters stay on, newest staff over the limit, nothing deleted,
  waiting customers still served (#51).
- [x] **B3. Admin screen.** `/admin`: shops, record outside payments, give free time, void, payments, sign-ups (#51).
- [x] **B4. Checkout with auto-renew.** Card or Maya through PayMongo Subscriptions (no GCash: PayMongo
  Subscriptions don't support it). Built and tested with test payments (#52) and against PayMongo's docs (#53).
- [ ] **B4a. Real PayMongo test run.** Blocked on B6. PayMongo replied (2026-12-13, case a83bfe90): Individual
  accounts can't use the Subscriptions API; recurring card payments need a Registered Business account. Their steps:
  1. Upgrade the PayMongo account to Registered Business (dashboard) and send the business documents (needs B6).
  2. Ask for Cards and Maya under Settings → Payment Methods once the upgrade is approved.
  3. Pass their risk and compliance review for recurring billing.
  4. A public website with business information, pricing, policies and support contact details (pricing is on the
     home page; policies and contact are B5).
  5. Then write to PayMongo again for the Subscriptions API review.
  Then run the 11 test cases in #53 and fix any field names their docs got wrong. Until then, money comes in through
  the admin's "Record outside payment".
- [ ] **B5. Terms page and privacy notice** (draft PR #30). Waiting on the owner's public contact inbox and address.
  PayMongo also needs these (B4a step 4).
- [ ] **B6. Business registration** (owner). DTI and BIR before charging money. This is a small cost; check the
  current fees. PayMongo card and Maya auto-renew needs it too (B4a).

## C. Max plan features (build when a shop asks)

- [ ] **C1. Branches.** One owner, several shop locations. The plan lists say "coming soon" until this ships
  (`test/seo.test.ts` checks it).
- [x] **C2. Food-park QR.** One QR code for every stall in a food park, each stall with its own Aqona account (any plan);
  only the park's owner needs Max. Up to 30 stalls. Needs migration 0013. Spec:
  `docs/superpowers/specs/2026-12-30-food-park-qr-design.md`.
  - [x] Part 1: the owner's Food park tab, the invite link, the customers' list (`/p/<park>`), leaving from Settings.
  - [x] Part 2: the print kit makes every size with the park's QR; the plan pages no longer say it's on its way.
- [ ] **C3. Priority support.** Max sells it, but there's no support channel yet.

## D. Trust and reach

- [x] **D1. Abuse protection.** "Report this shop" on customer pages, an admin switch to turn a shop off, and
  "Clear waiting" for staff (#54).
- [x] **D2. Filipino/Taglish wording** on the customer pages, the lock-screen alert and the TV display (#58).
  Each counter picks English or Taglish; customers can switch with EN | FIL. Staff pages stay in English.
- [ ] **D3. Sign-in and email screens** from the design canvas (after email sending exists).
- [x] **D4. Menu photos.** Owners add up to 5 menu photos (every plan; was 10 until 2026-12-06); customers browse them from Take a number
  and their ticket, with a "Pay at the counter only" warning. Photos with a QR code are refused. Needs migration 0011.
- [x] **D5. Admin removes one menu photo** from `/admin` without turning the shop off. The shop page shows the menu
  photos and promos with a Remove button; the admin gives a reason. No history table yet: who, what and why go to the
  Worker logs. The owner isn't told.
- [x] **D6. Promos.** The shop's promo posters under the ticket and on the TV: 1 on Free, up to 3 on Pro and Max;
  extra ones are kept but paused after a downgrade. Promos with a QR code are refused. Needs migration 0012.
  Shipped (#62). Spec: `docs/superpowers/specs/2026-12-05-promos-design.md`.
- [x] **D7. Admin removes one promo** from `/admin` without turning the shop off (same as D5; the poster and its small
  copy are both deleted).
- [x] **D9. Words that fit the place.** Onboarding asks "What kind of place is it?" (Shop or food, Clinic, Office,
  Barangay or government, Event, Other) on the name step, Other picked by default; owners change it in Settings.
  Owner and staff pages say "your clinic", "your office"…; customer pages never say "shop" (they use the place's name).
  Spec: `docs/superpowers/specs/2026-12-13-place-kind-design.md`.
- [~] **D8. QR kit** (every kind of place, not only government offices).
  - [x] Part 1, print kit: the counter's `/q/<slug>/qr` page makes an A4 poster, an A5 standee, a 2 × 3 ft tarpaulin and a
    4 in round sticker, each as PDF and PNG at its exact size, in the owner's browser (no cost). Words follow the kind of
    place and English/Taglish, plus an optional extra line. Spec: `docs/superpowers/specs/2026-12-13-print-kit-design.md`.
  - [x] Part 2a, serving windows: one counter (one QR, one line) served from several named windows ("Room 3",
    "Teller 1", "Pickup"); each staff device picks its window and Notify, the ticket, the lock-screen alert and the TV
    say where to go. Free 1 window, Pro up to 5, Max up to 10 per counter. Spec:
    `docs/superpowers/specs/2026-12-14-serving-windows-design.md`. Replaces the 2026-11-21 design on `feat/counters`.
  - [x] Part 2b: one QR where the customer picks a service (Cedula, Clearance, Business Permit), each with its own numbers.
    Each service is a counter (so Free has 1, Pro up to 5, Max up to 10). `/q/<any counter>/pick` lists every counter of
    the place with how many are waiting; tapping one opens its take-a-number page. The print kit's "The QR opens: A list
    of all counters" makes the files with that QR. One counter: `/pick` goes straight to it.
  - [x] Part 3: priority lane for seniors, PWDs and pregnant women. Off by default; the owner switches it on per counter
    (Settings). Customers tick a box when they take a number and go ahead of everyone waiting who didn't (owner,
    2026-12-20: option A, no ID check in the app; their own word, nothing kept but the tick). The ticket tells them to
    have their ID ready; staff can take priority off (or give it) while a ticket waits; the TV marks priority numbers.
    Still to check: the exact rules for offices that must have express lanes (RA 9994, RA 7277/10754).
  - Still no names, phone numbers or ID numbers asked of the public.

## Later, once there's money

- Buy `aqona.app`, then move Search Console and Bing to it, and redirect workers.dev to it. Old posters keep
  working through the redirect.
- Workers Paid (~$5 a month) for more daily requests.
- Scale, when there's a domain or money (review 2026-12-06; icons and scripts already moved to static files, broadcast and
  reconnects already fixed):
  - Cache menu and promo pictures at Cloudflare's edge (the Cache API does nothing on workers.dev).
  - An alert near the daily request limit: the free plan has no request alert; the admin page could show today's count
    from Cloudflare's stats with a read-only API token.
  - A rate-limit rule on the domain (WAF), so one script can't use up the day's requests.
  - Load test on a staging copy, not live. Local result (`npm run load-test`, 2026-12-06): a full counter of 988 phones,
    every phone updated in a median 106 ms (worst 587 ms) after a staff action.
- Email sending (sign-in codes, invites, receipts).
- Landing pages for each kind of shop, an "Aqona vs disc pagers" page, and listings (Facebook, Product Hunt,
  AlternativeTo).
- Cloudflare Web Analytics on the domain.
- Custom theme for paid plans.

## Code clean-ups (no decision needed)

- [x] `npm run smoke` runs to the end again (#79): `localSql` blocked Node past the dev server's 15 s idle limit, so a
  pooled connection died unnoticed. PayMongo calls now also time out after 15 s (#80).

- [x] Strict CSP `script-src` with per-page nonces; no inline handlers (#55).
- [x] `onclick="removeStaff(...)"` in the staff team list → `data-` attributes (#55).
- [x] The comment at the top of `src/plans.ts` now lists every limit that is checked (#57).
