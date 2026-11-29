# Abuse protection (backlog D1) — design

Date: 2026-11-29. Status: proposed (owner chose option A and the approach on 2026-11-29).

## Why
Anyone can sign up and name a shop anything, so someone could put a fake queue on Aqona's address to trick
people (security review 2026-11-22, item 7). Aqona needs a way to hear about it, a way to stop it, and staff need
a way to clean up when someone floods their queue with fake tickets.

## Goals
1. **Report this shop:** customers can report a shop from its join and ticket pages.
2. **Turn a shop off:** Aqona's admins can switch a shop off (and back on) from `/admin`. Nothing is deleted.
3. **Clear waiting tickets:** staff and owner can remove every waiting ticket at once.

## Non-goals
- No automatic turning off: reports never switch a shop off by themselves. An admin decides, so a real shop
  can't be taken down by people reporting it.
- No email to anyone (there's no email sending yet). Admins see reports on `/admin`.
- No reply to the reporter, and no way to contact them.
- No change to billing when a shop is turned off (see "Builder's calls").

## Anti-goals
- Storing anything about the reporter: no name, email, phone or IP address (Aqona's no-personal-data rule).
- Deleting a shop's data when it's turned off.

## Approach (chosen)
- **"Off" flag:** a new table `shop_block` (`workspace_id` primary key, `reason`, `blocked_by`, `blocked_at`). It
  is read in the same cached queue lookup every `/q/<slug>` request already makes (`findQueueBySlug`, cached
  30 s per Worker instance). No extra database read per request. Every server sees the switch within 30 seconds.
  Phones and counter screens already connected are disconnected when the shop is turned off, so they reconnect
  and see "unavailable" at once.
- **Reports:** a new table `shop_report` (`id`, `workspace_id`, `queue_id`, `reason`, `details`, `created_at`,
  `handled_at`, `handled_by`). Limited per device by a new rate limit `REPORT_LIMIT` (3 a minute) plus the same
  Turnstile check as the join page. The device address is used only for the limit and is never stored.
- **Clear waiting:** a new queue action inside the queue's Durable Object that removes only waiting tickets.

Considered and dropped:
- A flag on the `organization` row: that table belongs to Better Auth and changing it risks sign-in.
- A fresh check on every request: a database read on every customer page and status check to save up to 30 s.

## How it behaves

### Report this shop
- A small "Report this shop" link at the bottom of the join page and the ticket page (not on the display screen
  or poster). It opens `/q/<slug>/report`:
  ```
  Report Kape ni Juan
  What's wrong?
  ( ) It's fake or a scam
  ( ) The name or content is offensive
  ( ) It's spam
  ( ) Something else
  Details (optional) [______________]  (up to 500 characters)
  [Send report]
  Don't type your name, phone number or other personal details.
  ```
- After sending: "Thanks. Aqona will look into it." A repeat within the limit gets "Too many reports from this
  device. Try again in a minute."
- Works for a turned-off shop too (the link is on the "unavailable" page as well), so people can still say more.

### Turn a shop off (option A: everything off except the dashboard)
- For a turned-off shop, every `/q/<slug>/...` address for anyone except Aqona's admins:
  - pages (join, ticket, display, poster, counter page) show "This shop is unavailable." with the report link;
  - APIs answer `403 {"error":"unavailable", "message":"This shop is unavailable."}`, including joins;
  - live connections are refused.
- Aqona's admins still open the shop's pages, to look at what was reported.
- The owner's dashboard shows a red banner on that shop: "Aqona turned this shop off. Message Aqona if you think
  this is a mistake." The owner can still use the dashboard, including deleting their account.
- On `/admin`:
  - **Shops** list: an "Off" badge, and a filter for turned-off shops.
  - **Shop detail:** **Turn shop off** (asks for a reason, kept with the switch) / **Turn shop back on**.
  - **Reports** tab: open reports newest first, grouped by shop with a count, each with shop name and link,
    reason, details and time; buttons **Turn shop off** and **Mark handled**. Handled reports move to a
    "Handled" list.
- Turning off and back on is shown in the shop detail (who, when, reason).

### Clear waiting tickets
- On the counter page toolbar, for staff and owner: **Clear waiting**. Confirm: "Remove all 23 waiting customers?
  Their tickets end. Numbers keep counting." Only tickets still waiting are removed; people already called
  (notified, on the way, no-show) stay. Removed customers see "Removed. Your ticket was removed from the queue."
  (today's message).
- The activity log gets one line per removed ticket: "Removed (Clear waiting)" with who did it, so the log
  shows which numbers were cleared.
- Disabled when nobody is waiting.

## Builder's calls (owner can change)
- Turning a shop off doesn't touch its billing. The admin's switch shows "This shop pays by auto-renew" next to it
  when it does, so the admin can deal with it (refunds stay manual).
- Report reasons are the four above; the details box is optional.
- The report rate limit is 3 a minute per device.
- A turned-off shop's queues can't be reached, but they still reset daily as usual (no change inside the queue).

## What's left to the builder
- Exact layout of the report page (reuse the customer page look), the admin Reports tab and the banner.
- Where exactly "Clear waiting" sits in the counter toolbar.
- Tests: unit tests for the pure parts (report validation, clear-waiting in `queue-core.ts`), smoke for the
  routes (report saved and limited, turned-off shop refuses pages/APIs/joins for the public and staff but not
  admins, owner banner, clear waiting by staff, not by customers).
