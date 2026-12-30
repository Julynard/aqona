# Food-park QR: design

Status: approved by the owner (2026-12-30), with both recommendations below. Backlog C2.

## Intent and why
A food park prints one QR for its tables and entrance. A customer scans it, sees every stall, picks one and gets a number
in that stall's own line. Max already advertises this. Disc pagers can't do it: a disc belongs to one stall.

What exists: `/q/<counter>/pick` lists the counters of **one account**. That works when one owner runs every stall. In most
food parks each stall has its own owner, staff and money. This feature joins **separate Aqona shops** under one QR.

Success: a park with 12 stalls prints one poster. Each stall keeps its own account, line and reports. A customer at
table 7 scans once, picks a stall, and is buzzed when that stall's order is ready.

## Words
- **Park**: a list of stalls with its own name, address and QR. Staff pages say "Food park".
- **Stall**: one counter of any Aqona shop, listed in the park.
- **Park owner**: the owner of a Max shop who made the park. They need not sell food.

## Goals
1. A Max owner makes one park: name, English or Taglish. It gets a permanent address, `/p/<slug>`.
2. The park owner copies an invite link and sends it to stall owners. A signed-in shop owner opens it, picks which counter to
   list, and accepts. The stall can be on **any plan, Free too**.
3. The park owner's own counters can be added directly.
4. The park owner can reorder stalls and remove one. A stall owner can leave at any time.
5. `/p/<slug>` shows the park's name and each stall: name, people waiting, about how long. Tapping opens that stall's normal
   take-a-number page. Stalls that are paused show "Not taking numbers right now".
6. The print kit makes the park's poster, standee, tarpaulin and sticker with the park QR.

## Not in this version
- One ticket for several stalls, ordering, or payment. Customers take a number after ordering, as today.
- One TV for the whole park; stall categories, search or photos; park-wide reports.
- The park owner seeing or changing a stall's queue, tickets, staff or settings. **They can't, by design.**
- More than one park per shop, and branches (C1).

## Rules
- Up to 30 stalls in a park. A counter can be in one park at a time.
- Nobody is listed without their owner accepting. The invite link can be replaced, which stops the old one.
- A shop that Aqona turned off disappears from the list. A deleted counter does too.
- Turning off the park owner's shop closes the park page. Stalls' own QR codes keep working.
- **When Max ends** (after the 7-day grace): the park page stops listing stalls and says "This list is closed. Scan the QR at
  the stall." Nothing is deleted; it comes back when Max does. Stalls' own pages are never affected.
- Reporting stays per stall. No customer data is added anywhere.

## Screens (text sketches)
Customer, `/p/<slug>` (same look as today's pick page):
```
Riverside Food Park
Pick a stall
[ Ana's Milk Tea      4 waiting · about 6 min  > ]
[ Mang Tomas BBQ      No one waiting           > ]
[ Taco Corner         Not taking numbers now     ]
```
Park owner, new sidebar item "Food park" (locked with the upgrade message below Max):
```
Riverside Food Park   [Rename]   /p/riverside-food-park   [Print kit]
Invite link  [Copy] [Make a new link]
1. Ana's Milk Tea     [Up] [Down] [Remove]
2. Mang Tomas BBQ     [Up] [Down] [Remove]
[+ Add one of my counters]
```
Stall owner, opening the invite link:
```
Riverside Food Park wants to list your stall.
They see your stall's name and how many are waiting. They can't open your queue or see your customers.
Which counter?  (o) Counter 1
[Join the food park]  [No thanks]
```
The stall owner's Settings then shows "Listed in Riverside Food Park [Leave]".

## How it works
- Migration 0013, only new tables, so the old code keeps working while it lands:
  `park(id, workspace_id unique, slug unique, name, language, invite_token unique, created_at)` and
  `park_stall(queue_id primary key, park_id, position, added_at)`. Both follow their shop or counter when it is deleted.
- `queue_id` as the primary key enforces one park per counter. The 30 limit is checked in the same statement as the insert.
- Park addresses are never reused, like queue addresses.
- **Request cost is the main risk.** Asking 30 queues on every scan would use 30 Durable Object requests per customer. The
  finished list is kept for 30 seconds per park (`BriefCache`, from #92), so the counts can be up to 30 seconds old. The page
  doesn't refresh itself.
- A stall that doesn't answer is still listed, without its count, so a hiccup never hides a stall.
- `pick.html` and the print kit are reused; `/q/<counter>/pick` keeps working as now.
- Park rules go in `src/park.ts`, unit-tested. Smoke and browser checks cover making, inviting, joining, leaving and Max ending.

## Build order
1. PR 1: tables, rules, owner pages, invite and accept, customer page.
2. PR 2: print kit with the park QR; remove "on its way" from the food-park line on the plan pages (branches stay marked).

## Decisions (owner, 2026-12-30: both as recommended)
1. **Who pays?** Recommended: only the park owner (Max, ₱999). Stalls join on any plan, so joining is easy and each
   stall becomes a new Aqona shop. The alternative, every stall on Pro, earns more per park but makes filling a park much harder.
2. **When Max ends?** Recommended: the list closes after the grace week, as above. The alternative is to keep it open for
   free, which is kinder to customers but gives no reason to renew.
