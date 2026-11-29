import { test } from "node:test";
import assert from "node:assert/strict";
import { pausedQueueIds, overLimitUserIds, staffPaused, planBanner, planChip, shortDate } from "../src/over-limit.ts";
import { GRACE_MS } from "../src/plan-state.ts";
import type { PlanState } from "../src/plan-state.ts";

const ids = (s: Set<string>): string[] => [...s].sort();

test("oldest counters stay on", () => {
  const qs = [{ id: "c", created_at: 3 }, { id: "a", created_at: 1 }, { id: "b", created_at: 2 }];
  assert.deepEqual(ids(pausedQueueIds(qs, 1)), ["b", "c"]);
  assert.deepEqual(ids(pausedQueueIds(qs, 5)), []);
});

test("same creation time: id breaks the tie", () => {
  assert.deepEqual(ids(pausedQueueIds([{ id: "y", created_at: 1 }, { id: "x", created_at: 1 }], 1)), ["y"]);
});

test("owner always keeps a seat; newest staff are over", () => {
  const ms = [
    { userId: "s1", role: "member", createdAt: "2026-11-01T00:00:00.000Z" },
    { userId: "s3", role: "member", createdAt: "2026-11-03T00:00:00.000Z" },
    { userId: "own", role: "owner", createdAt: "2026-11-09T00:00:00.000Z" },
    { userId: "s2", role: "admin", createdAt: "2026-11-02T00:00:00.000Z" },
  ];
  assert.deepEqual(ids(overLimitUserIds(ms, 3)), ["s3"]);
  assert.deepEqual(ids(overLimitUserIds(ms, 1)), ["s1", "s2", "s3"]);
});

test("no staff limit means nobody is over", () => {
  assert.deepEqual(ids(overLimitUserIds([{ userId: "a", role: "owner", createdAt: "x" }, { userId: "b", role: "member", createdAt: "y" }], null)), []);
});

test("only staff can be paused", () => {
  const over = new Set(["u1"]);
  assert.equal(staffPaused("owner", "u1", over), false);
  assert.equal(staffPaused("superadmin", "u1", over), false);
  assert.equal(staffPaused("member", "u1", over), true);
  assert.equal(staffPaused("admin", "u1", over), true);
  assert.equal(staffPaused("member", "u2", over), false);
  assert.equal(staffPaused(null, "u1", over), false);
});

// Pro paid time ending Dec 5 2026, 00:00 in Manila.
const END = Date.parse("2026-12-04T16:00:00Z");
const st = (x: Partial<PlanState>): PlanState => ({ plan: "pro", status: "active", endsAt: END, graceEndsAt: END + GRACE_MS, renewSoon: false, comp: false, ...x });
const FREE: PlanState = { plan: "free", status: "free", endsAt: null, graceEndsAt: null, renewSoon: false, comp: false };

test("dates are shown in Manila time", () => {
  assert.equal(shortDate(END), "Dec 5");
});

test("banner copy", () => {
  assert.equal(planBanner(st({ renewSoon: true }), 0), "Your Pro plan ends on Dec 5. Renew to keep it.");
  assert.equal(planBanner(st({ renewSoon: true, comp: true }), 0), "Your free Pro time ends on Dec 5.");
  assert.equal(planBanner(st({ status: "grace" }), 0), "Your Pro plan ended on Dec 5. Renew by Dec 12, or extra counters pause.");
  assert.equal(planBanner(st({ status: "grace", comp: true, plan: "max" }), 0), "Your free Max time ended on Dec 5. Renew by Dec 12, or extra counters pause.");
  assert.equal(planBanner(FREE, 1), "You're on Free. 1 counter is paused.");
  assert.equal(planBanner(FREE, 3), "You're on Free. 3 counters are paused.");
  assert.equal(planBanner(FREE, 0), null);
  assert.equal(planBanner(st({}), 0), null);
});

test("plan chip", () => {
  assert.equal(planChip(FREE), "Free plan");
  assert.equal(planChip(st({})), "Pro plan");
  assert.equal(planChip(st({ renewSoon: true })), "Pro · ends Dec 5");
  assert.equal(planChip(st({ status: "grace", plan: "max" })), "Max · ends Dec 5");
});

const ON = { autoRenew: true, pastDue: false, hasSubscription: true };
const OFF = { autoRenew: false, pastDue: false, hasSubscription: true };

test("auto-renew on: no banner, plain chip", () => {
  assert.equal(planBanner(st({ renewSoon: true }), 0, ON), null);
  assert.equal(planChip(st({ renewSoon: true }), ON), "Pro plan");
});

test("auto-renew off: turn it back on", () => {
  assert.equal(planBanner(st({ renewSoon: true }), 0, OFF), "Your Pro plan ends on Dec 5. Turn auto-renew back on to keep it.");
  assert.equal(planBanner(st({}), 0, OFF), null);
  assert.equal(planChip(st({ renewSoon: true }), OFF), "Pro · ends Dec 5");
  // No subscription at all (free time or an outside payment): the PR 1 wording.
  assert.equal(planBanner(st({ renewSoon: true }), 0, { autoRenew: false, pastDue: false, hasSubscription: false }), "Your Pro plan ends on Dec 5. Renew to keep it.");
});

test("failed renewal in grace", () => {
  assert.equal(planBanner(st({ status: "grace" }), 0, { autoRenew: false, pastDue: true, hasSubscription: true }),
    "We couldn't charge your card for Pro. Update it by Dec 12, or extra counters pause.");
});
