import { test } from "node:test";
import assert from "node:assert/strict";
import { planState, addCycle, nextPeriod, compPeriod, GRACE_MS, REMIND_MS } from "../src/plan-state.ts";
import type { PlanPeriod, PaidPlan } from "../src/plan-state.ts";

const t = (iso: string): number => Date.parse(iso);
let n = 0;
const p = (plan: PaidPlan, start: string, end: string, extra: Partial<PlanPeriod> = {}): PlanPeriod => ({
  id: "p" + ++n, plan, cycle: "month", startsAt: t(start), endsAt: t(end), amountPhp: 299, method: "manual", voidedAt: null, ...extra,
});
const NOV1 = "2026-11-01T00:00:00Z", DEC1 = "2026-12-01T00:00:00Z", JAN1 = "2027-01-01T00:00:00Z";
const DAY = 86_400_000;

test("no periods is Free", () => {
  assert.deepEqual(planState([], t(NOV1)), { plan: "free", status: "free", endsAt: null, graceEndsAt: null, renewSoon: false, comp: false });
});

test("a period covering now is active", () => {
  const s = planState([p("pro", NOV1, DEC1)], t("2026-11-10T00:00:00Z"));
  assert.equal(s.status, "active");
  assert.equal(s.plan, "pro");
  assert.equal(s.endsAt, t(DEC1));
  assert.equal(s.graceEndsAt, t(DEC1) + GRACE_MS);
  assert.equal(s.renewSoon, false);
});

test("the highest plan covering now wins", () => {
  const s = planState([p("pro", NOV1, DEC1), p("max", "2026-11-15T00:00:00Z", "2026-12-15T00:00:00Z")], t("2026-11-20T00:00:00Z"));
  assert.equal(s.plan, "max");
  assert.equal(s.endsAt, t("2026-12-15T00:00:00Z"));
});

test("back-to-back periods chain", () => {
  const s = planState([p("pro", NOV1, DEC1), p("pro", DEC1, JAN1)], t("2026-11-10T00:00:00Z"));
  assert.equal(s.endsAt, t(JAN1));
});

test("a gap breaks the chain", () => {
  const s = planState([p("pro", NOV1, DEC1), p("pro", "2026-12-03T00:00:00Z", "2027-01-03T00:00:00Z")], t("2026-11-10T00:00:00Z"));
  assert.equal(s.endsAt, t(DEC1));
});

test("renew soon starts 7 days before the end", () => {
  const ps = [p("pro", NOV1, DEC1)];
  assert.equal(planState(ps, t(DEC1) - REMIND_MS).renewSoon, true);
  assert.equal(planState(ps, t(DEC1) - REMIND_MS - 1).renewSoon, false);
});

test("ends_at is exclusive: the end moment is grace", () => {
  const s = planState([p("pro", NOV1, DEC1)], t(DEC1));
  assert.equal(s.status, "grace");
  assert.equal(s.plan, "pro");
  assert.equal(s.endsAt, t(DEC1));
  assert.equal(s.graceEndsAt, t("2026-12-08T00:00:00Z"));
  assert.equal(s.renewSoon, false);
});

test("grace lasts 7 days, then Free", () => {
  const ps = [p("pro", NOV1, DEC1)];
  assert.equal(planState(ps, t("2026-12-08T00:00:00Z") - 1).status, "grace");
  const s = planState(ps, t("2026-12-08T00:00:00Z"));
  assert.equal(s.status, "free");
  assert.equal(s.plan, "free");
  assert.equal(s.endsAt, null);
});

test("in grace the plan comes from the period that ended last", () => {
  const s = planState([p("max", "2026-10-01T00:00:00Z", NOV1), p("pro", NOV1, DEC1)], t("2026-12-03T00:00:00Z"));
  assert.equal(s.status, "grace");
  assert.equal(s.plan, "pro");
});

test("a future period doesn't apply yet", () => {
  const s = planState([p("pro", "2026-12-10T00:00:00Z", "2027-01-10T00:00:00Z", { method: "comp" })], t("2026-12-03T00:00:00Z"));
  assert.equal(s.status, "free");
});

test("voided periods are ignored", () => {
  assert.equal(planState([p("pro", NOV1, DEC1, { voidedAt: 1 })], t("2026-11-10T00:00:00Z")).status, "free");
});

test("comp is reported for free time", () => {
  assert.equal(planState([p("pro", NOV1, DEC1, { method: "comp", amountPhp: 0 })], t("2026-11-10T00:00:00Z")).comp, true);
  assert.equal(planState([p("pro", NOV1, DEC1)], t("2026-11-10T00:00:00Z")).comp, false);
});

test("addCycle keeps month ends (Manila midnight)", () => {
  assert.equal(addCycle(t("2027-01-30T16:00:00Z"), "month"), t("2027-02-27T16:00:00Z")); // Jan 31 -> Feb 28 2027
  assert.equal(addCycle(t("2028-01-30T16:00:00Z"), "month"), t("2028-02-28T16:00:00Z")); // Jan 31 -> Feb 29 2028
  assert.equal(addCycle(t("2028-02-28T16:00:00Z"), "year"), t("2029-02-27T16:00:00Z")); // Feb 29 2028 -> Feb 28 2029
  assert.equal(addCycle(t("2026-11-27T16:00:00Z"), "month"), t("2026-12-27T16:00:00Z")); // Nov 28 -> Dec 28
  assert.equal(addCycle(t("2026-11-28T03:04:05.678Z"), "month"), t("2026-12-28T03:04:05.678Z")); // time of day kept
});

test("nextPeriod: first payment starts on payment day", () => {
  const paidAt = t("2026-11-28T03:00:00Z");
  assert.deepEqual(nextPeriod([], "month", paidAt), { startsAt: paidAt, endsAt: addCycle(paidAt, "month") });
});

test("nextPeriod: early renewal starts at the end", () => {
  assert.equal(nextPeriod([p("pro", NOV1, DEC1)], "month", t("2026-11-25T00:00:00Z")).startsAt, t(DEC1));
});

test("nextPeriod: renewal during grace keeps the schedule", () => {
  const r = nextPeriod([p("pro", NOV1, DEC1)], "year", t("2026-12-05T00:00:00Z"));
  assert.equal(r.startsAt, t(DEC1));
  assert.equal(r.endsAt, addCycle(t(DEC1), "year"));
});

test("nextPeriod: after grace starts on payment day", () => {
  const paidAt = t(DEC1) + GRACE_MS;
  assert.equal(nextPeriod([p("pro", NOV1, DEC1)], "month", paidAt).startsAt, paidAt);
});

test("nextPeriod ignores voided periods", () => {
  const paidAt = t("2026-11-25T00:00:00Z");
  assert.equal(nextPeriod([p("pro", NOV1, DEC1, { voidedAt: 1 })], "month", paidAt).startsAt, paidAt);
});

test("compPeriod starts after paid time", () => {
  assert.deepEqual(compPeriod([p("pro", NOV1, DEC1)], 30, t("2026-11-20T00:00:00Z")), { startsAt: t(DEC1), endsAt: t(DEC1) + 30 * DAY });
});

test("compPeriod during grace or with no periods starts now", () => {
  const now = t("2026-12-03T00:00:00Z");
  assert.equal(compPeriod([p("pro", NOV1, DEC1)], 7, now).startsAt, now);
  assert.deepEqual(compPeriod([], 7, now), { startsAt: now, endsAt: now + 7 * DAY });
});
