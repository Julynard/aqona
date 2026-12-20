import { test } from "node:test";
import assert from "node:assert/strict";
import { QueueCore, MAX_TICKETS_PER_DAY, isPushEndpoint, pushPayload, queueGate, wifiQr, wifiInfo, offRefuses, onboardingWifi } from "../src/queue-core.ts";
import type { Settings, Ticket } from "../src/queue-core.ts";

let counter = 0;
const newId = () => (++counter).toString(16).padStart(12, "0");
const NOW = Date.UTC(2026, 10, 20, 2, 0); // 2026-11-20 10:00 in Manila
const MIN = 60_000;
function join(q: QueueCore, body: { name?: unknown; key?: unknown } = {}): { ticket: Ticket; created: boolean } {
  const r = q.join(body, { now: NOW, newId });
  if ("error" in r) throw new Error("queue unexpectedly full");
  return r;
}
const KEY = "a".repeat(32);
const sub = (n = 1) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: "x", auth: "y" } });

test("customers joining one after another get 1, 2, 3 with no duplicates", () => {
  const q = new QueueCore();
  const nums = Array.from({ length: 20 }, () => join(q).ticket.num);
  assert.deepEqual(nums, Array.from({ length: 20 }, (_, i) => i + 1));
  assert.equal(new Set(q.list().map((t) => t.id)).size, 20);
});

test("double tap / retry with the same join key returns the same ticket", () => {
  const q = new QueueCore();
  const a = join(q, { name: "Ana", key: KEY });
  const b = join(q, { name: "Ana", key: KEY });
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(b.ticket.id, a.ticket.id);
  assert.equal(q.tickets.size, 1);
  assert.equal(join(q, { key: "b".repeat(32) }).ticket.num, 2);
});

test("a malformed join key is ignored instead of matching other tickets", () => {
  const q = new QueueCore();
  join(q, { key: "not-a-key" });
  assert.equal(join(q, { key: "not-a-key" }).created, true);
});

test("names are trimmed and cut to 30 characters", () => {
  const q = new QueueCore();
  assert.equal(join(q, { name: "  " + "x".repeat(50) + "  " }).ticket.name, "x".repeat(30));
  assert.equal(join(q, { name: 42 }).ticket.name, "42");
  assert.equal(join(q).ticket.name, "");
});

test("the queue refuses new tickets after 999 in one day", () => {
  const q = new QueueCore({ meta: { nextNum: MAX_TICKETS_PER_DAY } });
  assert.equal(join(q).ticket.num, MAX_TICKETS_PER_DAY);
  assert.deepEqual(q.join({}, { now: NOW, newId }), { error: "full" });
});

test("buzz, ack, done follow the normal flow", () => {
  const q = new QueueCore();
  const { id } = join(q).ticket;
  assert.equal(q.act("buzz", id).ok, true);
  assert.equal(q.status(id), "buzzing");
  assert.equal(q.act("ack", id).ok, true);
  assert.equal(q.status(id), "coming");
  assert.equal(q.act("buzz", id).ok, true, "staff can buzz again if the customer said coming but didn't show");
  assert.equal(q.act("done", id).ok, true);
  assert.equal(q.status(id), "done");
});

test("a late 'OK, coming' after staff tapped Done does not bring the ticket back", () => {
  const q = new QueueCore();
  const { id } = join(q).ticket;
  q.act("buzz", id);
  q.act("done", id);
  assert.equal(q.act("ack", id).ok, false);
  assert.equal(q.status(id), "done");
});

test("ack only works while buzzing, and nothing re-opens a done ticket", () => {
  const q = new QueueCore();
  const { id } = join(q).ticket;
  assert.equal(q.act("ack", id).ok, false);
  assert.equal(q.status(id), "waiting");
  q.act("done", id);
  assert.equal(q.act("buzz", id).ok, false);
  assert.equal(q.act("done", id).ok, false);
});

test("re-notifying a notified ticket restarts its claim timer and is saved", () => {
  const q = new QueueCore();
  const { id } = join(q).ticket;
  q.act("buzz", id, NOW);
  q.takeChanges();
  const r = q.act("buzz", id, NOW + 60_000);
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  assert.equal(q.tickets.get(id)?.claimBy, NOW + 60_000 + 5 * 60_000);
  assert.equal(q.tickets.get(id)?.calledAt, NOW, "first call time is kept for the wait estimate");
  assert.equal(q.takeChanges().put.length, 1);
});

test("notify starts a claim timer from the claim time setting (default 5 minutes)", () => {
  const q = new QueueCore();
  const { id } = join(q).ticket;
  q.act("buzz", id, NOW);
  assert.equal(q.tickets.get(id)?.claimBy, NOW + 5 * MIN);
  q.setSettings({ claimMinutes: 2 }, NOW);
  const b = join(q).ticket;
  q.act("buzz", b.id, NOW);
  assert.equal(q.tickets.get(b.id)?.claimBy, NOW + 2 * MIN);
  assert.equal(q.tickets.get(id)?.claimBy, NOW + 5 * MIN, "changing the setting leaves running timers alone");
});

test("when the claim timer runs out a notified ticket becomes No show", () => {
  const q = new QueueCore();
  const a = join(q).ticket;
  const b = join(q).ticket;
  q.act("buzz", a.id, NOW);
  assert.deepEqual(q.expireClaims(NOW + 5 * MIN - 1), []);
  assert.equal(q.status(a.id), "buzzing");
  q.takeChanges();
  assert.deepEqual(q.expireClaims(NOW + 5 * MIN), [a.id]);
  assert.equal(q.status(a.id), "noshow");
  assert.equal(q.status(b.id), "waiting", "waiting tickets have no timer");
  assert.equal(q.takeChanges().put.length, 1);
  assert.deepEqual(q.expireClaims(NOW + 10 * MIN), [], "expires once");
});

test("'On the way' still becomes No show if the customer doesn't arrive in time", () => {
  const q = new QueueCore();
  const { id } = join(q).ticket;
  q.act("buzz", id, NOW);
  q.act("ack", id, NOW + MIN);
  assert.deepEqual(q.expireClaims(NOW + 5 * MIN), [id]);
  assert.equal(q.status(id), "noshow");
});

test("a No show can be notified again or marked done, but not acknowledged", () => {
  const q = new QueueCore();
  const { id } = join(q).ticket;
  q.act("buzz", id, NOW);
  q.expireClaims(NOW + 5 * MIN);
  assert.equal(q.act("ack", id, NOW + 6 * MIN).ok, false);
  assert.equal(q.act("buzz", id, NOW + 6 * MIN).ok, true);
  assert.equal(q.status(id), "buzzing");
  assert.equal(q.tickets.get(id)?.claimBy, NOW + 11 * MIN);
  q.expireClaims(NOW + 11 * MIN);
  assert.equal(q.act("done", id, NOW + 12 * MIN).ok, true);
  assert.equal(q.status(id), "done");
  assert.equal(q.tickets.get(id)?.claimBy, null);
});

test("next alarm is the earlier of the daily reset and the first claim deadline", () => {
  const q = new QueueCore();
  q.scheduleNextReset(NOW);
  assert.equal(q.nextAlarmAt(), q.meta.nextResetAt);
  const a = join(q).ticket;
  const b = join(q).ticket;
  q.act("buzz", b.id, NOW + MIN);
  q.act("buzz", a.id, NOW + 2 * MIN);
  assert.equal(q.nextAlarmAt(), NOW + 6 * MIN);
  q.act("done", b.id, NOW + 3 * MIN);
  assert.equal(q.nextAlarmAt(), NOW + 7 * MIN);
  q.setSettings({ autoReset: false }, NOW);
  q.act("done", a.id, NOW + 3 * MIN);
  assert.equal(q.nextAlarmAt(), null);
});

test("place in line counts waiting tickets ahead; called tickets have no place", () => {
  const q = new QueueCore();
  const [a, b, c] = [join(q).ticket, join(q).ticket, join(q).ticket];
  assert.equal(q.waitingCount(), 3);
  assert.deepEqual([a, b, c].map((t) => q.place(t.id)), [1, 2, 3]);
  q.act("buzz", b.id, NOW);
  assert.equal(q.place(b.id), null);
  assert.equal(q.place(c.id), 2, "staff serving out of order still moves everyone behind up");
  assert.equal(q.waitingCount(), 2);
  q.act("remove", a.id);
  assert.equal(q.place(c.id), 1);
});

test("wait estimate needs 3 called tickets, then uses the typical time per ticket", () => {
  const q = new QueueCore();
  const t = Array.from({ length: 6 }, () => join(q).ticket); // all joined at NOW
  assert.equal(q.waitMinutes(1), null);
  q.act("buzz", t[0]!.id, NOW + 4 * MIN);
  q.act("done", t[1]!.id, NOW + 6 * MIN); // served without a notify still counts
  assert.equal(q.waitMinutes(1), null, "two samples are not enough");
  q.act("buzz", t[2]!.id, NOW + 9 * MIN);
  // time at the front of the line: 4, 2, 3 minutes -> typical (median) 3 minutes
  assert.equal(q.waitMinutes(1), 3);
  assert.equal(q.waitMinutes(3), 9);
});

test("wait estimate ignores idle time before a customer arrived", () => {
  const q = new QueueCore();
  for (let i = 0; i < 3; i++) {
    // one customer an hour, each served 2 minutes after joining
    const r = q.join({}, { now: NOW + i * 60 * MIN, newId });
    if ("error" in r) throw new Error("full");
    q.act("buzz", r.ticket.id, NOW + i * 60 * MIN + 2 * MIN);
  }
  assert.equal(q.waitMinutes(1), 2);
});

test("customer view: status, place, wait and claim time left", () => {
  const q = new QueueCore();
  const a = join(q).ticket;
  const b = join(q).ticket;
  assert.deepEqual(q.customerView(b.id, NOW), { status: "waiting", place: 2, waitMin: null, claimLeftMs: null, windowName: null, priority: false });
  q.act("buzz", a.id, NOW);
  assert.deepEqual(q.customerView(a.id, NOW + MIN), { status: "buzzing", place: null, waitMin: null, claimLeftMs: 4 * MIN, windowName: null, priority: false });
  assert.deepEqual(q.customerView("ffffffffffff", NOW), { status: "gone", place: null, waitMin: null, claimLeftMs: null, windowName: null, priority: false });
});

test("queue name and claim time settings are validated", () => {
  const q = new QueueCore();
  // (read through a function so TypeScript doesn't narrow the values between setSettings calls)
  const settings = (): Settings => q.meta.settings;
  assert.equal(settings().queueName, "");
  assert.equal(settings().claimMinutes, 5);
  assert.deepEqual(q.setSettings({ queueName: "  Ana's Milk Tea · Counter 1  ", claimMinutes: 10 }, NOW), { ok: true });
  assert.equal(settings().queueName, "Ana's Milk Tea · Counter 1");
  assert.equal(settings().claimMinutes, 10);
  q.setSettings({ queueName: "x".repeat(100) }, NOW);
  assert.equal(settings().queueName.length, 60);
  assert.equal(q.setSettings({ queueName: 5 }, NOW).ok, false);
  for (const bad of [0, 31, 2.5, "5"]) assert.equal(q.setSettings({ claimMinutes: bad }, NOW).ok, false);
  assert.equal(settings().claimMinutes, 10);
});

test("a queue saved before these features loads with defaults", () => {
  const legacy = { id: "0000000000aa", num: 1, name: "", status: "buzzing", key: null, createdAt: NOW, subs: [] };
  const q = new QueueCore({
    tickets: [legacy as unknown as Ticket],
    meta: { nextNum: 2, settings: { autoReset: true, resetTime: "00:00", timeZone: "Asia/Manila" } as Settings },
  });
  assert.equal(q.meta.settings.claimMinutes, 5);
  assert.equal(q.meta.settings.queueName, "");
  assert.equal(q.tickets.get("0000000000aa")?.claimBy, null);
  assert.deepEqual(q.expireClaims(NOW + 60 * MIN), [], "an old notified ticket without a timer never expires on its own");
  assert.equal(q.nextAlarmAt(), null);
});

test("actions on unknown or removed tickets do nothing", () => {
  const q = new QueueCore();
  const { id } = join(q).ticket;
  assert.equal(q.act("remove", id).removed, true);
  for (const a of ["buzz", "ack", "done", "remove"]) assert.equal(q.act(a, id).ok, false);
  assert.equal(q.act("explode", id).ok, false);
  assert.equal(q.status(id), "gone");
});

test("removing a ticket deletes it from storage, including its push addresses", () => {
  const q = new QueueCore();
  const { id } = join(q).ticket;
  q.subscribe(id, sub());
  q.takeChanges();
  q.act("remove", id);
  const c = q.takeChanges();
  assert.deepEqual(c.del, [id]);
  assert.equal(c.put.length, 0);
});

test("push subscriptions: validated, de-duplicated by address, dead ones dropped", () => {
  const q = new QueueCore();
  const { id } = join(q).ticket;
  assert.equal(q.subscribe(id, { endpoint: "http://insecure", keys: { p256dh: "x", auth: "y" } }), false);
  assert.equal(q.subscribe(id, { endpoint: "https://a" }), false);
  assert.equal(q.subscribe("000000000000", sub()), false);
  q.subscribe(id, sub(1));
  q.subscribe(id, sub(1));
  q.subscribe(id, sub(2));
  assert.equal(q.tickets.get(id)?.subs.length, 2);
  q.dropSub(id, sub(1).endpoint);
  assert.deepEqual(q.tickets.get(id)?.subs.map((s) => s.endpoint), [sub(2).endpoint]);
});

test("Notify alert result: sending, then sent or failed; none without alerts on", () => {
  const q = new QueueCore();
  const { id } = join(q).ticket;
  const alertOf = () => q.list().find((t) => t.id === id)?.alert;
  assert.equal(alertOf(), null, "a new ticket has no alert");
  q.act("buzz", id);
  assert.equal(alertOf(), null, "no alerts on: nothing is sent");
  q.subscribe(id, sub(1));
  q.act("buzz", id);
  assert.equal(alertOf(), "sending");
  q.takeChanges();
  q.alertResult(id, true);
  assert.equal(alertOf(), "sent");
  assert.deepEqual(q.takeChanges().put.map((t) => t.id), [id], "the result is saved");
  q.act("buzz", id);
  assert.equal(alertOf(), "sending", "a repeat Notify sends again");
  q.alertResult(id, false);
  assert.equal(alertOf(), "failed");
  q.alertResult("000000000000", true); // ticket removed meanwhile: no crash
});

test("tickets saved before alert results existed load with no alert", () => {
  const q = new QueueCore({ tickets: [{ id: "abcabcabcabc", num: 1, name: "", status: "waiting", key: null, createdAt: 1, subs: [] } as never] });
  assert.equal(q.list()[0]?.alert, null);
});

test("push addresses: only the browsers' push services are accepted", () => {
  for (const ok of [
    "https://fcm.googleapis.com/fcm/send/abc", "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/QGx", "https://wns2-par02p.notify.windows.com/w/?token=abc",
  ]) assert.equal(isPushEndpoint(ok), true, ok);
  for (const bad of [
    "https://push.example.com/x", "http://fcm.googleapis.com/fcm/send/x", "https://fcm.googleapis.com:8443/x",
    "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x", "https://evilpush.apple.com/x",
    "https://127.0.0.1/x", "not a url", 42, null, "https://fcm.googleapis.com/" + "a".repeat(2048),
  ]) assert.equal(isPushEndpoint(bad), false, String(bad));
  const q = new QueueCore();
  const { id } = join(q).ticket;
  assert.equal(q.subscribe(id, { endpoint: "https://push.example.com/x", keys: { p256dh: "x", auth: "y" } }), false);
  assert.equal(q.tickets.get(id)?.subs.length, 0);
});

test("starting a new day clears every ticket and restarts numbering at #1", () => {
  const q = new QueueCore();
  const a = join(q).ticket;
  const b = join(q).ticket;
  q.subscribe(b.id, sub());
  q.takeChanges();
  const cleared = q.reset(NOW + 1000);
  assert.deepEqual(cleared.sort(), [a.id, b.id].sort());
  assert.equal(q.tickets.size, 0);
  assert.equal(join(q).ticket.num, 1);
  const c = q.takeChanges();
  assert.equal(c.clearAll, true);
  assert.equal(c.meta?.nextNum, 2);
});

test("yesterday's ticket reports 'reset', a removed one reports 'gone'", () => {
  const q = new QueueCore();
  const old = join(q).ticket;
  q.reset(NOW);
  assert.equal(q.status(old.id), "reset");
  const removed = join(q).ticket;
  q.act("remove", removed.id);
  assert.equal(q.status(removed.id), "gone");
});

test("a join key from yesterday makes a new ticket after the reset", () => {
  const q = new QueueCore();
  const a = join(q, { key: KEY }).ticket;
  q.reset(NOW);
  const b = join(q, { key: KEY });
  assert.equal(b.created, true);
  assert.notEqual(b.ticket.id, a.id);
});

test("automatic reset defaults to midnight Manila (16:00 UTC)", () => {
  const q = new QueueCore();
  assert.equal(q.autoResetIfDue(NOW), null);
  assert.equal(q.meta.nextResetAt, Date.UTC(2026, 10, 20, 16, 0));
});

test("automatic reset runs once its time has passed, then schedules the next day", () => {
  const q = new QueueCore();
  q.scheduleNextReset(NOW);
  join(q);
  join(q);
  assert.equal(q.autoResetIfDue(Date.UTC(2026, 10, 20, 15, 59)), null);
  const cleared = q.autoResetIfDue(Date.UTC(2026, 10, 20, 16, 0, 5));
  assert.equal(cleared?.length, 2);
  assert.equal(q.tickets.size, 0);
  assert.equal(q.meta.nextResetAt, Date.UTC(2026, 10, 21, 16, 0));
  assert.equal(q.autoResetIfDue(Date.UTC(2026, 10, 20, 16, 1)), null, "does not reset twice");
});

test("a reset missed while nobody was around happens on the next request", () => {
  const q = new QueueCore();
  q.scheduleNextReset(NOW);
  join(q);
  const threeDaysLater = NOW + 3 * 86400_000;
  assert.equal(q.autoResetIfDue(threeDaysLater)?.length, 1);
  assert.ok((q.meta.nextResetAt ?? 0) > threeDaysLater);
});

test("turning automatic reset off stops it", () => {
  const q = new QueueCore();
  q.scheduleNextReset(NOW);
  assert.deepEqual(q.setSettings({ autoReset: false }, NOW), { ok: true });
  assert.equal(q.meta.nextResetAt, null);
  join(q);
  assert.equal(q.autoResetIfDue(NOW + 2 * 86400_000), null);
  assert.equal(q.tickets.size, 1);
});

test("reset time and time zone can be changed; bad values are refused", () => {
  const q = new QueueCore();
  assert.deepEqual(q.setSettings({ resetTime: "05:30" }, NOW), { ok: true });
  assert.equal(q.meta.nextResetAt, Date.UTC(2026, 10, 20, 21, 30)); // 05:30 Manila next day
  assert.deepEqual(q.setSettings({ timeZone: "Asia/Tokyo" }, NOW), { ok: true });
  assert.equal(q.meta.nextResetAt, Date.UTC(2026, 10, 20, 20, 30)); // 05:30 Tokyo
  assert.equal(q.setSettings({ resetTime: "24:00" }, NOW).ok, false);
  assert.equal(q.setSettings({ resetTime: "7pm" }, NOW).ok, false);
  assert.equal(q.setSettings({ timeZone: "Mars/Base" }, NOW).ok, false);
  assert.equal(q.setSettings({ autoReset: "yes" }, NOW).ok, false);
  assert.equal(q.meta.settings.resetTime, "05:30", "a refused change leaves settings as they were");
});

test("state saved and loaded again gives the same queue", () => {
  const q = new QueueCore();
  q.scheduleNextReset(NOW);
  const a = join(q, { name: "Ana" }).ticket;
  join(q);
  q.act("buzz", a.id);
  const c = q.takeChanges();
  const again = new QueueCore({ tickets: c.put.map((t) => JSON.parse(JSON.stringify(t))), meta: JSON.parse(JSON.stringify(c.meta)) });
  assert.deepEqual(again.list(), q.list());
  assert.equal(join(again).ticket.num, 3);
  assert.equal(again.meta.nextResetAt, q.meta.nextResetAt);
});

test("push payload links to the ticket under its queue's address", () => {
  const q = new QueueCore();
  const t = join(q, { name: "Ana" }).ticket;
  assert.deepEqual(pushPayload(t, "/q/anas-milk-tea", "Ana's Milk Tea"), {
    title: "Your order is ready · No. 001",
    body: "Ana, come to the counter at Ana's Milk Tea.",
    url: `/q/anas-milk-tea/t/${t.id}`,
    tag: `ticket-${t.id}`,
  });
  const nameless = join(q).ticket;
  assert.equal(pushPayload(nameless, "", "").body, "Come to the counter.");
  assert.equal(pushPayload(nameless, "", "").url, `/t/${nameless.id}`);
});

test("a queue object that was never set up, or was deleted, only accepts set-up", () => {
  assert.equal(queueGate({ initialized: true, deleted: false }, "/api/join"), "serve");
  assert.equal(queueGate({ initialized: false, deleted: false }, "/api/join"), "gone", "an empty object (e.g. after a wipe and restart) serves nothing");
  assert.equal(queueGate({ initialized: false, deleted: false }, "/ws/staff"), "gone");
  assert.equal(queueGate({ initialized: false, deleted: false }, "/internal/init"), "init");
  assert.equal(queueGate({ initialized: true, deleted: false }, "/internal/init"), "init");
  assert.equal(queueGate({ initialized: true, deleted: false }, "/internal/wipe"), "wipe");
  assert.equal(queueGate({ initialized: false, deleted: false }, "/internal/health"), "health", "the health check works on an object that was never set up");
  assert.equal(queueGate({ initialized: false, deleted: true }, "/internal/health"), "health");
  assert.equal(queueGate({ initialized: true, deleted: true }, "/api/state"), "gone");
  assert.equal(queueGate({ initialized: true, deleted: true }, "/internal/init"), "gone", "a deleted queue is never set up again");
});

// ---------- "Only people at the shop" (location or today's code) ----------
const SHOP = { lat: 14.5995, lng: 120.9842 }; // Manila
const nearby = (q: QueueCore, body: Record<string, unknown>) => q.join(body, { now: NOW, newId });
function nearbyQueue(): QueueCore {
  const q = new QueueCore();
  assert.deepEqual(q.setSettings({ shopLat: SHOP.lat, shopLng: SHOP.lng, nearbyOnly: true }, NOW), { ok: true });
  return q;
}

test("any settings change is saved, even when the reset time stays the same", () => {
  const q = new QueueCore();
  q.scheduleNextReset(NOW);
  q.takeChanges();
  q.setSettings({ queueName: "Ana's" }, NOW);
  assert.equal(q.takeChanges().meta?.settings.queueName, "Ana's");
});

test("nearby-only is off by default and needs the shop's location first", () => {
  const q = new QueueCore();
  assert.equal(q.meta.settings.nearbyOnly, false);
  assert.equal(q.setSettings({ nearbyOnly: true }, NOW).ok, false, "no location yet");
  assert.equal(q.meta.settings.nearbyOnly, false, "a refused change applies nothing");
  assert.deepEqual(q.setSettings({ shopLat: SHOP.lat, shopLng: SHOP.lng, nearbyOnly: true }, NOW), { ok: true });
  assert.equal(q.setSettings({ shopLat: null, shopLng: null }, NOW).ok, false, "can't drop the location while it's on");
  for (const bad of [{ shopLat: 91, shopLng: 0 }, { shopLat: 0, shopLng: 181 }, { shopLat: "14", shopLng: 120 }, { shopLat: 14 }, { shopLat: NaN, shopLng: 1 }]) {
    assert.equal(new QueueCore().setSettings(bad, NOW).ok, false, JSON.stringify(bad));
  }
});

test("nearby-only: a phone at the shop joins; one far away or with no location is refused", () => {
  const q = nearbyQueue();
  assert.ok("ticket" in nearby(q, { lat: SHOP.lat + 0.0009, lng: SHOP.lng, acc: 20 }), "about 100 m away");
  assert.deepEqual(nearby(q, { lat: SHOP.lat + 0.009, lng: SHOP.lng, acc: 20 }), { error: "nearby" }, "about 1 km away");
  assert.deepEqual(nearby(q, {}), { error: "nearby" }, "no location");
  assert.deepEqual(nearby(q, { lat: "x", lng: SHOP.lng }), { error: "nearby" });
});

test("nearby-only: poor GPS gets some slack, but only up to a limit", () => {
  const q = nearbyQueue();
  const at450m = { lat: SHOP.lat + 0.00405, lng: SHOP.lng };
  assert.ok("ticket" in nearby(q, { ...at450m, acc: 200 }), "300 m + 200 m accuracy covers 450 m");
  assert.deepEqual(nearby(q, { ...at450m, acc: 20 }), { error: "nearby" });
  assert.deepEqual(nearby(q, { lat: SHOP.lat + 0.009, lng: SHOP.lng, acc: 50_000 }), { error: "nearby" }, "huge accuracy is capped");
});

test("nearby-only: today's code works instead of location; a wrong code doesn't", () => {
  const q = nearbyQueue();
  const code = q.meta.joinCode!;
  assert.match(code, /^\d{4}$/);
  assert.ok("ticket" in nearby(q, { code }));
  assert.ok("ticket" in nearby(q, { code: ` ${code.slice(0, 2)} ${code.slice(2)} ` }), "spaces are ignored");
  assert.deepEqual(nearby(q, { code: code === "0000" ? "1111" : "0000" }), { error: "nearby" });
  assert.deepEqual(nearby(q, { code: 1234 }), { error: "nearby" });
});

test("nearby-only: a retry with the same key gets its ticket back without checking again", () => {
  const q = nearbyQueue();
  const key = "d".repeat(32);
  const first = nearby(q, { key, code: q.meta.joinCode });
  assert.ok("ticket" in first);
  const again = nearby(q, { key });
  assert.ok("ticket" in again && again.ticket.id === first.ticket.id && !again.created);
});

test("nearby-only off: location and code are ignored", () => {
  const q = new QueueCore();
  assert.ok("ticket" in nearby(q, {}));
  assert.ok("ticket" in nearby(q, { lat: 0, lng: 0 }));
});

test("today's code: always set and saved, and a new day gives a new one", () => {
  const q = new QueueCore();
  assert.match(q.meta.joinCode!, /^\d{4}$/);
  assert.equal(q.takeChanges().meta?.joinCode, q.meta.joinCode, "a new code is saved");
  assert.equal(new QueueCore({ meta: { joinCode: "4821" } }).meta.joinCode, "4821", "a saved code is kept");
  q.reset(NOW, "5555");
  assert.equal(q.meta.joinCode, "5555");
  assert.equal(q.takeChanges().meta?.joinCode, "5555");
});

test("display view: numbers only, latest Notify first, waiting in order", () => {
  const q = new QueueCore();
  const a = join(q, { name: "Ana", key: "k".repeat(32) }).ticket;
  const b = join(q, { name: "Ben", key: "l".repeat(32) }).ticket;
  const c = join(q, { name: "Cy", key: "m".repeat(32) }).ticket;
  join(q, { key: "n".repeat(32) });
  q.act("buzz", a.id, NOW + MIN);
  q.act("buzz", b.id, NOW + 2 * MIN);
  q.act("ack", b.id, NOW + 3 * MIN);
  let v = q.displayView();
  assert.deepEqual(v.calling, [b.num, a.num], "on the way counts as called; latest Notify first");
  assert.deepEqual(v.preparing, [c.num, c.num + 1]);
  assert.equal(JSON.stringify(v).includes("Ana"), false, "never shows names");
  q.act("buzz", a.id, NOW + 4 * MIN);
  assert.deepEqual(q.displayView().calling, [a.num, b.num], "a repeat Notify moves to the front");
  q.act("done", a.id, NOW + 5 * MIN);
  v = q.displayView();
  assert.deepEqual(v.calling, [b.num], "done leaves Now calling");
  assert.equal(v.type, "display");
});

test("display settings: numbers only by default; first names only when switched on", () => {
  let n = 0;
  const core = new QueueCore();
  const join = (name: string) => { const r = core.join({ name }, { now: 1_000 + n, newId: () => "d".repeat(11) + n++ }); if ("error" in r) throw new Error(r.error); return r.ticket; };
  const a = join("Zed Secret"), b = join("  Maria Clara  "), c = join("");
  core.act("buzz", a.id, 2_000);
  const plain = core.displayView();
  assert.equal(plain.names, undefined);
  assert.equal(plain.off, false);
  assert.equal(plain.qr, true);
  assert.ok(core.setSettings({ displayNames: true }, 3_000).ok);
  const named = core.displayView();
  assert.deepEqual(named.names, { [a.num]: "Zed", [b.num]: "Maria" });
  assert.ok(!JSON.stringify(named).includes("Secret"));
  assert.equal(c.num in (named.names ?? {}), false);
});

test("display settings: screen off shows nothing; QR can be hidden; bad values refused", () => {
  const core = new QueueCore();
  core.join({ name: "Ana" }, { now: 1_000, newId: () => "e".repeat(12) });
  assert.ok(core.setSettings({ displayQr: false }, 2_000).ok);
  assert.equal(core.displayView().qr, false);
  assert.ok(core.setSettings({ displayOn: false, displayNames: true }, 2_000).ok);
  const v = core.displayView();
  assert.equal(v.off, true);
  assert.deepEqual([v.calling, v.preparing, v.names], [[], [], undefined]);
  assert.equal(core.setSettings({ displayNames: "yes" }, 2_000).ok, false);
});

test("display promos: on by default, can be switched off per counter, bad values refused", () => {
  const core = new QueueCore();
  assert.equal(core.displayView().promos, true);
  assert.ok(core.setSettings({ displayPromos: false }, 2_000).ok);
  assert.equal(core.displayView().promos, false);
  assert.equal(core.setSettings({ displayPromos: "no" }, 2_000).ok, false);
  assert.ok(core.setSettings({ displayPromos: true, displayOn: false }, 2_000).ok);
  assert.equal(core.displayView().promos, false, "screen off: no promos either");
});

test("display promos: counters saved before the switch existed show promos", () => {
  const old = new QueueCore({ meta: { settings: { queueName: "Old counter" } as Settings } });
  assert.equal(old.meta.settings.displayPromos, true);
  assert.equal(old.displayView().promos, true);
});

test("Wi-Fi QR text: the format phone cameras read, with special characters escaped", () => {
  assert.equal(wifiQr("AnasMilkTea-Guest", "milktea123"), "WIFI:T:WPA;S:AnasMilkTea-Guest;P:milktea123;;");
  assert.equal(wifiQr("Ana's; Tea", "p:a\"s,s\\"), String.raw`WIFI:T:WPA;S:Ana's\; Tea;P:p\:a\"s\,s\\;;`);
  assert.equal(wifiQr("Open Cafe", null), "WIFI:T:nopass;S:Open Cafe;;");
});

test("Wi-Fi settings: checked, shown on the display, and on the poster only if the password stays the same", () => {
  const core = new QueueCore();
  assert.equal(core.displayView().wifi, undefined);
  assert.equal(core.setSettings({ wifiOn: true }, 1).ok, false); // needs a name
  assert.equal(core.setSettings({ wifiOn: true, wifiSsid: "Guest", wifiPass: "short" }, 1).ok, false); // WPA needs 8+
  assert.equal(core.setSettings({ wifiSsid: "x".repeat(33) }, 1).ok, false);
  assert.ok(core.setSettings({ wifiOn: true, wifiSsid: " Guest ", wifiPass: "milktea123" }, 1).ok);
  assert.deepEqual(core.displayView().wifi, { ssid: "Guest", pass: "milktea123", qr: "WIFI:T:WPA;S:Guest;P:milktea123;;" });
  assert.ok(wifiInfo(core.meta.settings, true));
  assert.ok(core.setSettings({ wifiStable: false }, 1).ok);
  assert.equal(wifiInfo(core.meta.settings, true), null); // not printed
  assert.ok(core.displayView().wifi); // still on the display screen
  assert.ok(core.setSettings({ wifiOpen: true, wifiPass: "" }, 1).ok);
  assert.equal(core.displayView().wifi!.pass, null);
  assert.ok(core.setSettings({ wifiOn: false }, 1).ok);
  assert.equal(core.displayView().wifi, undefined);
});

test("Clear waiting removes only waiting tickets and keeps the numbering", () => {
  const q = new QueueCore();
  const [t1, t2, t3, t4, t5] = Array.from({ length: 5 }, () => join(q).ticket);
  q.act("buzz", t2!.id, NOW);
  q.act("buzz", t3!.id, NOW); q.act("ack", t3!.id, NOW);
  q.act("done", t4!.id, NOW);
  const removed = q.clearWaiting();
  assert.deepEqual(removed.map((t) => t.num), [t1!.num, t5!.num]);
  assert.deepEqual([...q.tickets.values()].map((t) => t.status).sort(), ["buzzing", "coming", "done"]);
  assert.equal(q.waitingCount(), 0);
  assert.equal(q.status(t1!.id), "gone");
  assert.equal(join(q).ticket.num, t5!.num + 1);
  assert.deepEqual(q.clearWaiting().map((t) => t.status), ["waiting"]); // only the one just joined
  assert.deepEqual(q.clearWaiting(), []);
  const changes = q.takeChanges();
  assert.ok(changes.del.includes(t1!.id) && changes.del.includes(t5!.id));
});

test("a queue whose shop is off refuses everyone but Aqona's admins; the Worker's own calls still work", () => {
  for (const p of ["/api/info", "/api/status/abc", "/api/join", "/ws/t/abc", "/ws/display", "/ws/staff", "/api/state", "/api/clear-waiting"]) {
    assert.equal(offRefuses(true, p, false), true, p);
    assert.equal(offRefuses(true, p, true), false, p);
    assert.equal(offRefuses(false, p, false), false, p);
  }
  for (const p of ["/internal/kick", "/internal/unkick", "/internal/wipe", "/internal/log"]) assert.equal(offRefuses(true, p, false), false, p);
});

test("Clear waiting keeps no-show tickets", () => {
  const q = new QueueCore();
  const a = join(q).ticket, b = join(q).ticket;
  q.act("buzz", a.id, NOW);
  q.expireClaims(NOW + 60 * MIN);
  assert.equal(q.tickets.get(a.id)!.status, "noshow");
  assert.deepEqual(q.clearWaiting().map((t) => t.id), [b.id]);
  assert.equal(q.tickets.get(a.id)!.status, "noshow");
});

test("Wi-Fi typed during onboarding: optional, checked like Settings", () => {
  assert.deepEqual(onboardingWifi(undefined), { ok: true, wifi: null }); // skipped
  assert.deepEqual(onboardingWifi(null), { ok: true, wifi: null });
  assert.equal(onboardingWifi("yes").ok, false);
  assert.equal(onboardingWifi({ pass: "milktea123" }).ok, false); // needs a name
  assert.equal(onboardingWifi({ ssid: "Guest", pass: "short" }).ok, false); // WPA needs 8+
  assert.equal(onboardingWifi({ ssid: "x".repeat(33), pass: "milktea123" }).ok, false);
  assert.deepEqual(onboardingWifi({ ssid: " Guest ", pass: "milktea123" }),
    { ok: true, wifi: { wifiOn: true, wifiSsid: "Guest", wifiPass: "milktea123", wifiOpen: false, wifiStable: true } });
  const changing = onboardingWifi({ ssid: "Guest", pass: "milktea123", stable: false });
  assert.ok(changing.ok && changing.wifi && changing.wifi.wifiStable === false); // display screen only
  // Open network: no password kept, and always printable (nothing to change).
  assert.deepEqual(onboardingWifi({ ssid: "Open Cafe", pass: "ignored-pass", open: true, stable: false }),
    { ok: true, wifi: { wifiOn: true, wifiSsid: "Open Cafe", wifiPass: "", wifiOpen: true, wifiStable: true } });
  const core = new QueueCore();
  const ok = onboardingWifi({ ssid: "Guest", pass: "milktea123" });
  assert.ok(ok.ok && ok.wifi && core.setSettings(ok.wifi, 1).ok); // what the new queue saves
  assert.deepEqual(wifiInfo(core.meta.settings, true), { ssid: "Guest", pass: "milktea123", qr: "WIFI:T:WPA;S:Guest;P:milktea123;;" });
});

test("each counter has a language for its customers: English unless the owner picks Taglish", () => {
  const q = new QueueCore();
  assert.equal(q.meta.settings.language, "en");
  assert.equal(q.setSettings({ language: "fil" }, NOW).ok, true);
  assert.equal(q.meta.settings.language, "fil");
  const bad = q.setSettings({ language: "xx" }, NOW);
  assert.equal(bad.ok, false);
  assert.equal(q.meta.settings.language, "fil");
  assert.equal(q.displayView().language, "fil");
});

test("a ticket keeps its customer's language, and the alert uses it over the counter's", () => {
  const q = new QueueCore();
  const fil = join(q, { lang: "fil" } as never).ticket;
  const none = join(q, { lang: "de" } as never).ticket;
  assert.equal(fil.lang, "fil");
  assert.equal(none.lang, null);
  assert.equal(pushPayload(fil, "", "Ana's", "en").title, "Ready na ang order mo · No. 001");
  assert.equal(pushPayload(none, "", "Ana's", "fil").title, "Ready na ang order mo · No. 002"); // no choice: the counter's
  assert.equal(pushPayload(none, "", "Ana's", "en").title, "Your order is ready · No. 002");
  assert.equal(q.setLang(fil.id, "en"), true);
  assert.equal(pushPayload(fil, "", "Ana's", "fil").title, "Your order is ready · No. 001");
  assert.equal(q.setLang(fil.id, "xx"), false);
  assert.equal(q.setLang("000000000000", "fil"), false);
});

test("the ticket's language goes to its page, and a repeated join can change it", () => {
  const q = new QueueCore();
  const key = "b".repeat(32);
  const first = join(q, { key, lang: "en" } as never);
  assert.equal(q.publicTicket(first.ticket).lang, "en");
  const again = join(q, { key, lang: "fil" } as never); // the reply was lost, the customer switched and tapped again
  assert.equal(again.created, false);
  assert.equal(again.ticket.lang, "fil");
  const none = join(q).ticket;
  assert.equal(q.publicTicket(none).lang, null);
});

test("staff see how many times a ticket was notified", () => {
  const q = new QueueCore();
  const { id } = join(q).ticket;
  const calls = () => q.list().find((t) => t.id === id)?.calls;
  assert.equal(calls(), 0);
  q.act("buzz", id, NOW);
  assert.equal(calls(), 1);
  q.act("buzz", id, NOW + 60_000);
  q.act("ack", id, NOW + 70_000);
  q.act("buzz", id, NOW + 80_000); // "On the way", then called again
  assert.equal(calls(), 3);
  q.act("done", id, NOW + 90_000);
  assert.equal(calls(), 3, "Done doesn't count as a call");
  // A ticket saved before this count existed reads as 0.
  delete (q.tickets.get(id) as { calls?: number }).calls;
  assert.equal(calls(), 0);
});

test("every phone's view at once matches each phone's own view (places and wait worked out once)", () => {
  const q = new QueueCore();
  const ids = Array.from({ length: 12 }, () => join(q).ticket.id);
  // Three called and done, so the wait estimate is on.
  ids.slice(0, 3).forEach((id, i) => { q.act("buzz", id, NOW + (i + 1) * MIN); q.act("done", id, NOW + (i + 1) * MIN + 1000); });
  q.act("buzz", ids[3]!, NOW + 5 * MIN);
  const all = [...ids, "ffffffffffff"];
  const views = q.customerViews(all, NOW + 6 * MIN);
  for (const id of all) assert.deepEqual(views.get(id), q.customerView(id, NOW + 6 * MIN), id);
  assert.equal(views.get(ids[4]!)?.place, 1);
  assert.equal(views.get(ids[11]!)?.place, 8);
  assert.ok((views.get(ids[11]!)?.waitMin ?? 0) > 0);
});

test("a full counter's update stays quick (999 phones)", () => {
  const q = new QueueCore();
  const ids = Array.from({ length: 999 }, () => join(q).ticket.id);
  ids.slice(0, 10).forEach((id, i) => { q.act("buzz", id, NOW + (i + 1) * MIN); q.act("done", id, NOW + (i + 1) * MIN + 1); });
  const t0 = performance.now();
  const views = q.customerViews(ids, NOW + 20 * MIN);
  const ms = performance.now() - t0;
  assert.equal(views.size, 999);
  assert.ok(ms < 50, `took ${ms.toFixed(1)} ms`);
});

// ---------- serving windows (spec 2026-12-14) ----------
function withWindows(names: string[], limit = 5): { q: QueueCore; ids: string[] } {
  const q = new QueueCore();
  q.setWindowLimit(limit);
  const r = q.setWindows(names.map((name) => ({ name })), newId);
  assert.equal(r.ok, true);
  return { q, ids: q.meta.settings.windows.map((w) => w.id) };
}

test("with one window, Notify works as before and stores no window", () => {
  const q = new QueueCore();
  const t = join(q).ticket;
  assert.equal(q.act("buzz", t.id, NOW).ok, true);
  assert.equal(t.window, null);
  assert.equal(t.windowName, null);
  assert.equal(q.customerView(t.id, NOW).windowName, null);
});

test("with several windows, Notify must name an active window", () => {
  const { q, ids } = withWindows(["A", "B"]);
  const t = join(q).ticket;
  const r = q.act("buzz", t.id, NOW);
  assert.equal(r.ok, false);
  assert.equal(r.error, "window");
  assert.equal(t.status, "waiting");
  assert.equal(q.act("buzz", t.id, NOW, { window: ids[1] }).ok, true);
  assert.equal(t.windowName, "B");
  assert.equal(q.customerView(t.id, NOW).windowName, "B");
});

test("buzz with a removed window is refused", () => {
  const { q, ids } = withWindows(["A", "B", "C"]);
  assert.equal(q.setWindows([{ id: ids[0], name: "A" }, { id: ids[1], name: "B" }], newId).ok, true);
  const t = join(q).ticket;
  assert.equal(q.act("buzz", t.id, NOW, { window: ids[2] }).error, "window");
  assert.equal(t.status, "waiting");
});

test("buzz with a paused window is refused", () => {
  const { q, ids } = withWindows(["A", "B", "C"]);
  q.setWindowLimit(2);
  const t = join(q).ticket;
  assert.equal(q.act("buzz", t.id, NOW, { window: ids[2] }).error, "window");
  assert.equal(q.act("buzz", t.id, NOW, { window: ids[1] }).ok, true);
});

test("notify from another window moves the ticket", () => {
  const { q, ids } = withWindows(["A", "B"]);
  const t = join(q).ticket;
  q.act("buzz", t.id, NOW, { window: ids[0] });
  const first = t.claimBy!;
  q.act("buzz", t.id, NOW + MIN, { window: ids[1] });
  assert.equal(t.windowName, "B");
  assert.ok(t.claimBy! > first);
});

test("renaming a window updates tickets called to it", () => {
  const { q, ids } = withWindows(["A", "B"]);
  const t = join(q).ticket;
  q.act("buzz", t.id, NOW, { window: ids[0] });
  assert.equal(q.setWindows([{ id: ids[0], name: "Room 9" }, { id: ids[1], name: "B" }], newId).ok, true);
  assert.equal(q.customerView(t.id, NOW).windowName, "Room 9");
  assert.equal(q.list()[0]!.windowName, "Room 9");
});

test("renaming a window updates no-show tickets called to it", () => {
  const { q, ids } = withWindows(["A", "B"]);
  const t = join(q).ticket;
  q.act("buzz", t.id, NOW, { window: ids[0] });
  q.expireClaims(NOW + 60 * MIN);
  assert.equal(t.status, "noshow");
  assert.equal(q.setWindows([{ id: ids[0], name: "Room 9" }, { id: ids[1], name: "B" }], newId).ok, true);
  assert.equal(q.customerView(t.id, NOW).windowName, "Room 9");
  assert.equal(q.list()[0]!.windowName, "Room 9");
});

test("renaming a window leaves done tickets alone", () => {
  const { q, ids } = withWindows(["A", "B"]);
  const t = join(q).ticket;
  q.act("buzz", t.id, NOW, { window: ids[0] });
  q.act("done", t.id, NOW);
  q.setWindows([{ id: ids[0], name: "Room 9" }, { id: ids[1], name: "B" }], newId);
  assert.equal(t.windowName, "A");
});

test("removing a window leaves called tickets with the old name", () => {
  const { q, ids } = withWindows(["A", "B"]);
  const t = join(q).ticket;
  q.act("buzz", t.id, NOW, { window: ids[1] });
  q.setWindows([{ id: ids[0], name: "A" }], newId);
  assert.equal(q.customerView(t.id, NOW).windowName, "B");
});

test("customer view has no window name while waiting", () => {
  const { q } = withWindows(["A", "B"]);
  const t = join(q).ticket;
  assert.equal(q.customerView(t.id, NOW).windowName, null);
  assert.equal(q.customerViews([t.id], NOW).get(t.id)!.windowName, null);
});

test("display view maps calling numbers to window names", () => {
  const { q, ids } = withWindows(["A", "B"]);
  const a = join(q).ticket, b = join(q).ticket;
  q.act("buzz", a.id, NOW, { window: ids[0] });
  q.act("buzz", b.id, NOW, { window: ids[1] });
  assert.deepEqual(q.displayView().windows, { 1: "A", 2: "B" });
  const plain = new QueueCore();
  const c = join(plain).ticket;
  plain.act("buzz", c.id, NOW);
  assert.equal(plain.displayView().windows, undefined);
});

test("setWindows refuses growing past the saved limit", () => {
  const q = new QueueCore();
  assert.equal(q.windowLimit(), 1);
  const r = q.setWindows([{ name: "A" }, { name: "B" }], newId);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.upgrade, true);
  assert.deepEqual(q.meta.settings.windows, []);
});

test("pushPayload names the window", () => {
  const { q, ids } = withWindows(["Room 3", "B"]);
  const t = join(q, { name: "Ana" }).ticket;
  q.act("buzz", t.id, NOW, { window: ids[0] });
  assert.equal(pushPayload(t, "", "Clinic").body, "Ana, go to Room 3 at Clinic.");
  assert.equal(pushPayload(t, "", "").body, "Ana, go to Room 3.");
  assert.equal(pushPayload(t, "", "Clinic", "fil").body, "Ana, pumunta sa Room 3 ng Clinic.");
  const nameless = join(q).ticket;
  q.act("buzz", nameless.id, NOW, { window: ids[0] });
  assert.equal(pushPayload(nameless, "", "Clinic").body, "Go to Room 3 at Clinic.");
  assert.equal(pushPayload(nameless, "", "", "fil").body, "Pumunta sa Room 3.");
});

test("the queue keeps the place's customer words; the alert title follows them", () => {
  const q = new QueueCore();
  assert.equal(q.placeWords(), "food");
  const t = join(q, { name: "Ana" }).ticket;
  q.act("buzz", t.id, NOW);
  assert.equal(pushPayload(t, "", "Clinic", "en", q.placeWords()).title, "Your order is ready · No. 001");
  q.setPlaceWords("general");
  assert.equal(q.placeWords(), "general");
  assert.equal(pushPayload(t, "", "Clinic", "en", q.placeWords()).title, "It's your turn · No. 001");
  assert.equal(pushPayload(t, "", "Clinic", "fil", q.placeWords()).title, "Ikaw na · No. 001");
  // Saved with the queue's state.
  assert.equal(new QueueCore({ meta: JSON.parse(JSON.stringify(q.meta)) }).placeWords(), "general");
});
