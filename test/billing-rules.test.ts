import { test } from "node:test";
import assert from "node:assert/strict";
import { periodForPayment, nextStatus, currentSubscription, scheduledSubscription, changeKind, billingProvider, renewalOf } from "../src/billing/rules.ts";
import type { Subscription } from "../src/billing/rules.ts";
import { addCycle, planState } from "../src/plan-state.ts";
import type { PlanPeriod, PaidPlan } from "../src/plan-state.ts";

const t = (iso: string): number => Date.parse(iso);
const NOV1 = "2026-11-01T00:00:00Z", DEC1 = "2026-12-01T00:00:00Z";
let n = 0;
const sub = (extra: Partial<Subscription> = {}): Subscription => ({
  id: "s" + ++n, workspaceId: "ws", provider: "simulated", providerRef: "sim_" + n, plan: "pro", cycle: "month",
  status: "active", cancelAtPeriodEnd: false, startsAt: t(NOV1), createdAt: t(NOV1), ...extra,
});
type P = PlanPeriod & { subscriptionId?: string | null };
const per = (plan: PaidPlan, start: string, end: string, subscriptionId: string | null = null, extra: Partial<P> = {}): P => ({
  id: "p" + ++n, plan, cycle: "month", startsAt: t(start), endsAt: t(end), amountPhp: 299, method: "simulated", voidedAt: null, subscriptionId, ...extra,
});

test("renewal continues the subscription's own schedule", () => {
  const s = sub();
  const ps = [per("pro", NOV1, DEC1, s.id)];
  assert.equal(periodForPayment(ps, s, t("2026-11-30T00:00:00Z")).startsAt, t(DEC1));
  assert.equal(periodForPayment(ps, s, t("2026-12-05T00:00:00Z")).startsAt, t(DEC1));
  const late = t("2026-12-09T00:00:00Z");
  assert.deepEqual(periodForPayment(ps, s, late), { startsAt: late, endsAt: addCycle(late, "month") });
});

test("voided periods of the subscription don't count as a renewal", () => {
  const s = sub();
  const paid = t("2026-11-20T00:00:00Z");
  assert.equal(periodForPayment([per("pro", NOV1, DEC1, s.id, { voidedAt: 1 })], s, paid).startsAt, paid);
});

test("first payment for a new shop starts now", () => {
  const paid = t("2026-11-28T03:00:00Z");
  assert.deepEqual(periodForPayment([], sub(), paid), { startsAt: paid, endsAt: addCycle(paid, "month") });
});

test("upgrade starts now even with Pro time left", () => {
  const paid = t("2026-11-20T00:00:00Z");
  assert.equal(periodForPayment([per("pro", NOV1, DEC1, "other")], sub({ plan: "max" }), paid).startsAt, paid);
});

test("same plan bought during grace keeps the schedule", () => {
  assert.equal(periodForPayment([per("pro", NOV1, DEC1, "other")], sub(), t("2026-12-04T00:00:00Z")).startsAt, t(DEC1));
});

test("lower plan bought during grace keeps the schedule", () => {
  assert.equal(periodForPayment([per("max", NOV1, DEC1, "other")], sub(), t("2026-12-04T00:00:00Z")).startsAt, t(DEC1));
});

test("scheduled subscription starts at its start date", () => {
  const s = sub({ startsAt: t(DEC1) });
  const r = periodForPayment([per("max", NOV1, DEC1, "other")], s, t("2026-11-25T00:00:00Z"));
  assert.equal(r.startsAt, t(DEC1));
  assert.equal(r.endsAt, addCycle(t(DEC1), "month"));
});

test("status moves", () => {
  assert.equal(nextStatus("pending", "payment.paid"), "active");
  assert.equal(nextStatus("past_due", "payment.paid"), "active");
  assert.equal(nextStatus("canceled", "payment.paid"), "canceled");
  assert.equal(nextStatus("ended", "payment.paid"), "ended");
  assert.equal(nextStatus("active", "payment.failed"), "past_due");
  assert.equal(nextStatus("pending", "payment.failed"), "pending");
  assert.equal(nextStatus("pending", "subscription.activated"), "active");
  assert.equal(nextStatus("canceled", "subscription.activated"), "canceled");
  assert.equal(nextStatus("active", "subscription.canceled"), "canceled");
  assert.equal(nextStatus("past_due", "subscription.ended"), "ended");
});

test("current and scheduled subscriptions", () => {
  const now = t("2026-11-20T00:00:00Z");
  const a = sub({ createdAt: 1 }), pd = sub({ status: "past_due", createdAt: 2 });
  const fut = sub({ startsAt: t(DEC1), createdAt: 3 }), gone = sub({ status: "canceled", createdAt: 4 }), pend = sub({ status: "pending", createdAt: 5 });
  assert.equal(currentSubscription([a, pd, fut, gone, pend], now)?.id, pd.id);
  assert.equal(scheduledSubscription([a, pd, fut, gone, pend], now)?.id, fut.id);
  assert.equal(currentSubscription([gone, pend], now), null);
  assert.equal(scheduledSubscription([a], now), null);
});

test("plan change kinds", () => {
  const now = t("2026-11-20T00:00:00Z");
  const free = planState([], now);
  const pro = planState([per("pro", NOV1, DEC1)], now);
  const max = planState([per("max", NOV1, DEC1)], now);
  const proGrace = planState([per("pro", NOV1, DEC1)], t("2026-12-03T00:00:00Z"));
  const maxGrace = planState([per("max", NOV1, DEC1)], t("2026-12-03T00:00:00Z"));
  const proSub = sub();
  assert.equal(changeKind(free, null, "pro", "month"), "new");
  assert.equal(changeKind(pro, proSub, "max", "month"), "upgrade");
  assert.equal(changeKind(max, sub({ plan: "max" }), "pro", "month"), "schedule");
  assert.equal(changeKind(pro, proSub, "pro", "year"), "schedule");
  assert.equal(changeKind(pro, sub({ cancelAtPeriodEnd: true }), "pro", "month"), "resume");
  assert.equal(changeKind(pro, proSub, "pro", "month"), "same");
  assert.equal(changeKind(proGrace, sub({ status: "past_due" }), "pro", "month"), "new");
  assert.equal(changeKind(maxGrace, null, "pro", "month"), "new");
  assert.equal(changeKind(pro, null, "pro", "month"), "schedule"); // free time or an outside payment, no subscription yet
});

test("simulated payments only locally or for admins", () => {
  assert.equal(billingProvider("simulated", "127.0.0.1", false), "simulated");
  assert.equal(billingProvider("simulated", "localhost", false), "simulated");
  assert.equal(billingProvider("simulated", "aqona.tagoonjulynard.workers.dev", false), null);
  assert.equal(billingProvider("simulated", "aqona.tagoonjulynard.workers.dev", true), "simulated");
  assert.equal(billingProvider(undefined, "localhost", true), null);
  assert.equal(billingProvider("paymongo", "localhost", true), null);
});

test("auto-renew comes from the subscription paying now", () => {
  assert.deepEqual(renewalOf(null), { autoRenew: false, pastDue: false, hasSubscription: false });
  assert.deepEqual(renewalOf(sub()), { autoRenew: true, pastDue: false, hasSubscription: true });
  assert.deepEqual(renewalOf(sub({ cancelAtPeriodEnd: true })), { autoRenew: false, pastDue: false, hasSubscription: true });
  assert.deepEqual(renewalOf(sub({ status: "past_due" })), { autoRenew: false, pastDue: true, hasSubscription: true });
});
