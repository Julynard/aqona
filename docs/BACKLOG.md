# Aqona backlog

Last updated: 2026-11-28.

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
  - After the test, check the Worker logs for "push address refused" and add any missing push hosts.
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

## B. Ready to take money

- [ ] **B1. Plan end dates.** Store "paid until" for each shop, with a renewal reminder a few days before it ends.
- [ ] **B2. Downgrade rules.** What happens to extra counters, staff, branding and reports when a paid plan ends.
- [ ] **B3. Admin screen.** A list of all shops, with sign-ups, plans and usage, and a way to change a plan from
  there. Today a plan can only be switched from inside each shop.
- [ ] **B4. PayMongo checkout** (GCash and cards). Check the current fees and the documents needed to accept live
  payments first (business registration such as DTI).
- [ ] **B5. Terms page and privacy notice** (draft PR #30). Waiting on the owner's public contact inbox and address.
- [ ] **B6. Business registration** (owner). DTI and BIR before charging money. This is a small cost; check the
  current fees.

## C. Max plan features (build when a shop asks)

- [ ] **C1. Branches.** One owner, several shop locations.
- [ ] **C2. Food-park QR.** One QR code for every stall in a food park.
- [ ] **C3. Priority support.** Max sells it, but there's no support channel yet.

## D. Trust and reach

- [ ] **D1. Abuse protection.** A "report this shop" link, an admin switch to turn a shop off, and a way for staff
  to clear many tickets at once.
- [ ] **D2. Filipino/Taglish wording**, starting with the customer pages.
- [ ] **D3. Sign-in and email screens** from the design canvas (after email sending exists).

## Later, once there's money

- Buy `aqona.app`, then move Search Console and Bing to it, and redirect workers.dev to it. Old posters keep
  working through the redirect.
- Workers Paid (~$5 a month) for more daily requests.
- Email sending (sign-in codes, invites, receipts).
- Landing pages for each kind of shop, an "Aqona vs disc pagers" page, and listings (Facebook, Product Hunt,
  AlternativeTo).
- Cloudflare Web Analytics on the domain.
- Custom theme for paid plans.

## Code clean-ups (no decision needed)

- Strict CSP `script-src` (per-page nonces; inline `onclick` handlers out first).
- `onclick="removeStaff(...)"` in the staff team list → `data-` attributes.
- The comment at the top of `src/plans.ts` says only the counter limit is checked. Staff limits and paid features
  are checked too now.
