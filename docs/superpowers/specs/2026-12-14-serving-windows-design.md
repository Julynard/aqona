# Serving windows: design

Status: draft for the owner's approval (2026-12-14). Replaces the counters design of 2026-11-21 (branch `feat/counters`),
which the owner approved then; this version fits the code as it is now.

## Intent and why
Some places serve one line from several windows: a bank's tellers, a clinic's rooms, a municipal office's windows, a
food place with separate pickup points (dine-in, take-out). Today Aqona assumes one place to go: the phone says "Come to
the counter". With several windows the customer gets buzzed but doesn't know where to walk.

Serving windows keep **one QR code, one line, one number each**, and every call names the window:
"#15, go to Window 2." It's the same pager promise, with the "where" added. It is not ordering and not a second line.

Why now: the owner has no pilot yet and chose to build. Banks, clinics and government offices are the long-wait places
where Aqona's range beats disc pagers, and they all have several windows. It also gives Pro a clear reason to pay.

Success: a clinic with 3 rooms prints one poster; each room's staff phone calls the next number; the customer's
screen, lock-screen alert and the TV all say which room to go to.

## Words
- **Counter** keeps today's meaning: a line with its own QR code and its own numbers (Pro sells "up to 5 counters";
  separate services like Cedula and Clearance are separate counters). Nothing about counters changes.
- **Window** is new: a place staff serve from, inside one counter. The owner names each one ("Window 2", "Room 3",
  "Teller 1", "Pickup"). Default names: "Window 1", "Window 2"… Staff pages call the feature "Windows".
- Customer pages, the alert and the TV only ever show the window's name, never the word "window" on its own.

## Goals
1. The owner adds, renames, reorders and removes windows for a counter in Settings (owner only).
2. Each staff device picks its window once ("This device: Room 3"); the choice is saved on that device, per counter,
   and can be changed any time from the Counter tab.
3. Notify from a device calls the ticket to that device's window. The ticket remembers the window.
4. The customer's ready screen says "Go to Room 3." / "Pumunta sa Room 3." (and the claim countdown stays).
5. The lock-screen alert body says the same (English or Taglish, per the ticket's language rule as today).
6. The TV's "Now calling" shows the window next to each number ("015 · Room 3").
7. The staff list shows the window on called tickets ("Notified · Room 3").
8. Re-Notify from another device moves the ticket to that device's window (restarts the claim timer, as today).
9. "Send to…" on a called ticket moves it to another window without the staff walking to that device (same effect as
   a re-Notify from that window: new alert, timer restarts).
10. Activity log: Notify rows say which window.

## Plans (owner decision, 2026-12-14: option A)
- Free: 1 window per counter. With 1 window nothing changes anywhere: no picker, no window names, "Come to the counter".
- Pro: up to 5 windows per counter. Max: up to 10 windows per counter.
- New limit `windows` in `src/plans.ts` (`Limits`), shown on the home page plan cards and in the app's plan texts
  (tests check printed plan facts as they do for prices).
- After a downgrade (grace over): the first windows by position up to the limit stay; the rest stay saved but are
  **paused**: not offered in the picker, and a device set to a paused window is asked to pick again. Tickets already
  called to a paused window keep their window name until done. Same spirit as paused promos and counters.
- Over the limit when adding: the Add button explains and offers the upgrade (same pattern as adding counters).

## Non-goals
- Separate lines per window, customers choosing a window, per-window numbering.
- Assigning waiting tickets to windows in advance. Whichever window is free calls the next number.
- One screen running several windows at once (owner chose one device per window, 2026-11-21).
- Windows tied to staff accounts. The device decides; staff swap windows and share phones.
- Reports per window (later, if a shop asks).
- One QR where the customer picks a service (separate feature, backlog D8 part 2b).
- Changes to how counters, QR codes or posters work.

## Anti-goals (a failure even if it works)
- A Free shop or any 1-window counter looks or behaves any differently than today.
- A customer is told a window that no longer exists or is wrong after a "Send to…".
- Windows collect anything about customers (still no names required, no phone numbers).

## Approaches considered
1. **Windows in the counter's own settings, in its Durable Object (picked).** The list lives with the line; each ticket
   stores the window id that last called it. Notify already runs there, so no extra lookup.
2. Windows in D1. Rejected: every Notify and every customer view would need a second lookup; D1 holds accounts, not
   live queue state.
3. Each window as its own counter, linked. Rejected: breaks one QR and one line.
4. Window tied to the staff account. Rejected: staff swap windows and share phones; the owner chose device in November.

## How it works (decided)
- Queue settings gain `windows: { id, name }[]` (ordered). A counter with none behaves as one unnamed window (today).
  Existing counters need no data migration: missing = none.
- A ticket gains `window: string | null` (the id of the window that last called it) and `windowName` (its name at
  call time). Both are set by Notify and "Send to…", kept through "On the way", and never cleared (done and no-show
  tickets keep them).
- The buzz action takes an optional window id. Unknown or paused id with more than one active window = refused with a
  clear error ("Pick your window again"), so a stale device can't call to a removed window.
- Customer view, public ticket and push payload carry the window's **name** (looked up at send time). Renaming a
  window updates connected phones and the TV right away (normal broadcast).
- Removing a window that has called tickets: allowed; those tickets keep showing the stored `windowName` until done.
  Builder's call, so removal never leaves a phone saying nothing. A rename updates `windowName` on tickets currently
  called to that window.
- Display view: `calling` entries carry the window name when there is more than one active window.
- Plan limit reaches the Durable Object from the Worker, which already knows the plan for every queue request
  (`access`): the Worker passes the active-window limit on staff calls (a header set only by the Worker, like the admin
  header), and the DO uses it for add-window and for which windows are paused. The DO saves the last limit it was
  given, so customer views, the TV and the claim timer (which run without a staff call) use it; a changed plan takes
  effect at the next staff action. Builder's call.
- Device choice: `localStorage`, key per counter (e.g. `aqWindow:<queueId>`). Staff on a 1-window counter never see it.

## Screens (text sketches)

Counter tab, 3 windows, this device on Room 3:
```
Counter                                   [This device: Room 3 ▾]  ● Live
No. | Customer | Phone | Status              | Actions
015 | Ana      |  ●    | Notified · Room 3   | [Notify] [Done] [Send to… ▾]
016 |          |  ●    | Waiting             | [Notify] [Done]
```
First visit on a multi-window counter: a small prompt before Notify works: "Which window is this device?" with the
window names as buttons.

Customer ready screen:
```
Your order is ready.
Go to Room 3.
4:52 left
```
(The heading follows today's words and place kind; only the "Come to the counter" line becomes the window line.)

TV "Now calling":
```
NOW CALLING
015  Room 3      012  Window 1
```

Settings (owner), new card "Windows":
```
Windows   (Pro: up to 5)
Window 1   [Rename] [↑] [↓] [Remove]
Room 3     [Rename] [↑] [↓] [Remove]
[+ Add window]
```
Free: the card shows "1 window. More windows come with Pro." and the upgrade link.

## Words (English / Taglish)
- Ready screen: "Go to {name}." / "Pumunta sa {name}."
- Alert body: "{Name}, go to {name}." / "{Name}, pumunta sa {name}." (falls back to today's text with one window)
- TV: the name next to the number; the header line "Please come to the counter" stays only with one window,
  otherwise a line that doesn't say "window" (places may call them rooms or tellers), e.g. "Go where it says next to
  your number" / "Pumunta sa nakasulat sa tabi ng number mo". Builder's call; the owner reviews it in the PR.
- Exact Taglish wording is the builder's draft; the owner reviews it in the PR (as with D2).

## Constraints
- Core rules stay pure and synchronous in `src/queue-core.ts`, unit-tested (no `await` between read and write).
- Strict CSP: new buttons use `data-click` and the page's `ACTIONS` allowlist.
- No new requests per phone: window names ride on the existing broadcast.
- No D1 migration needed (settings are JSON in the DO). If the builder finds one is needed, it must work with the old
  code for the moment between migration and deploy.
- Customer pages never say "shop" (`test/page-words.test.ts`).

## Left to the builder
Window id format, how the picker and "Send to…" menu look (follow the canvas style), exact error texts, the header
name for the limit, kiosk mode's window label, tests' shape, and whether "Send to…" is a menu or a small dialog.
