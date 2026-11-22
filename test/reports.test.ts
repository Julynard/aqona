import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeDay, mergeDay, buildReport, localDate, weekday, hourLabel } from "../src/reports.ts";
import { QueueCore } from "../src/queue-core.ts";

const TZ = "Asia/Manila";
// 22 Nov 2026, 10:00 Manila = 02:00 UTC
const AT = Date.UTC(2026, 10, 22, 2, 0, 0);
const MIN = 60_000;

test("a day's summary counts customers, served, no-shows, waits and hours in the shop's time", () => {
  const s = summarizeDay([
    { createdAt: AT, calledAt: AT + 4 * MIN, status: "done" },
    { createdAt: AT + 30 * MIN, calledAt: AT + 36 * MIN, status: "noshow" },
    { createdAt: AT + 4 * 60 * MIN, calledAt: null, status: "waiting" },
  ], 4, AT, TZ);
  assert.equal(s.date, "2026-11-22");
  assert.equal(s.customers, 4); // one ticket was removed, but it was still handed out
  assert.equal(s.served, 1);
  assert.equal(s.noShows, 1);
  assert.equal(s.waitCount, 2);
  assert.equal(s.waitSumMs, 10 * MIN);
  assert.equal(s.hours[10], 2);
  assert.equal(s.hours[14], 1);
});

test("the date follows the shop's time zone, not UTC", () => {
  assert.equal(localDate(Date.UTC(2026, 10, 21, 17, 0), TZ), "2026-11-22"); // 1 am Manila
  assert.equal(localDate(Date.UTC(2026, 10, 21, 15, 0), TZ), "2026-11-21"); // 11 pm Manila
});

test("two summaries of one date add up", () => {
  const a = summarizeDay([{ createdAt: AT, calledAt: AT + MIN, status: "done" }], 1, AT, TZ);
  const m = mergeDay(a, a);
  assert.equal(m.customers, 2);
  assert.equal(m.hours[10], 2);
  assert.equal(m.waitSumMs, 2 * MIN);
});

test("a report lists every day, totals them and finds the busiest day and hours", () => {
  const day = (date: string, customers: number, hour: number) => ({ date, customers, served: customers, noShows: 1, waitSumMs: customers * 5 * MIN, waitCount: customers, hours: Array.from({ length: 24 }, (_, i) => (i === hour ? customers : 0)) });
  const r = buildReport([day("2026-11-20", 10, 14), day("2026-11-22", 30, 19), day("2026-11-22", 2, 9), day("2026-10-01", 99, 8)], { now: AT, timeZone: TZ, span: 7 });
  assert.deepEqual(r.days.map((d) => d.date), ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22"]);
  assert.equal(r.customers, 42); // the October day is outside the 7 days
  assert.equal(r.perDay, 6);
  assert.equal(r.avgWaitMin, 5);
  assert.equal(r.noShows, 3);
  assert.equal(r.noShowPct, 7);
  assert.deepEqual(r.busiest, { date: "2026-11-22", weekday: "Sun", customers: 32 });
  assert.deepEqual(r.peaks, ["7pm"]);
});

test("an empty report has no busiest day, no averages and no peaks", () => {
  const r = buildReport([], { now: AT, timeZone: TZ, span: 30 });
  assert.equal(r.days.length, 30);
  assert.equal(r.customers, 0);
  assert.equal(r.busiest, null);
  assert.equal(r.avgWaitMin, null);
  assert.equal(r.noShowPct, null);
  assert.deepEqual(r.peaks, []);
});

test("labels", () => {
  assert.equal(weekday("2026-11-22"), "Sun");
  assert.deepEqual([0, 9, 12, 19].map(hourLabel), ["12am", "9am", "12pm", "7pm"]);
});

test("a new day keeps the day that ended for Reports", () => {
  let n = 0;
  const core = new QueueCore({ meta: { settings: { timeZone: TZ } as never } });
  const a = core.join({}, { now: AT, newId: () => "a".repeat(11) + n++ });
  if ("error" in a) throw new Error("join failed");
  core.act("buzz", a.ticket.id, AT + 3 * MIN);
  core.act("done", a.ticket.id, AT + 5 * MIN);
  core.join({}, { now: AT + MIN, newId: () => "b".repeat(11) + n++ });
  core.takeChanges();
  core.reset(AT + 10 * 60 * MIN);
  const c = core.takeChanges();
  assert.equal(c.days.length, 1);
  assert.equal(c.days[0]!.customers, 2);
  assert.equal(c.days[0]!.served, 1);
  assert.equal(c.days[0]!.waitSumMs, 3 * MIN);
  assert.equal(core.today(AT + 11 * 60 * MIN).customers, 0);
  core.reset(AT + 12 * 60 * MIN); // nothing happened since: no empty day saved
  assert.equal(core.takeChanges().days.length, 0);
});
