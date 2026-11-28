import { test } from "node:test";
import assert from "node:assert/strict";
import { periodForPayment, nextStatus, currentSubscription, scheduledSubscription, changeKind, billingProvider, renewalOf, planForRenewal, isFirstPayment, cancelNow, payOpenInvoice, mustStopNow, recheckCheckout, nextChargeAt, changeDate, recheckRenewal, keepsOnFirstPayment } from "../src/billing/rules.ts";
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
type P = PlanPeriod & { subscriptionId?: string | null; reference?: string | null };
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

test("test payments for everyone only when the local setting says so, else only admins", () => {
  assert.equal(billingProvider("simulated", "1", false), "simulated");
  assert.equal(billingProvider("simulated", undefined, false), null);
  assert.equal(billingProvider("simulated", "", false), null);
  assert.equal(billingProvider("simulated", undefined, true), "simulated");
  assert.equal(billingProvider(undefined, "1", true), null);
  assert.equal(billingProvider("paymongo", "1", true), null);
});

test("PayMongo: everyone with a live key, only admins (or the local test setting) with a test key, nobody without one", () => {
  assert.equal(billingProvider("paymongo", undefined, false, "sk_live_abc"), "paymongo");
  assert.equal(billingProvider("paymongo", undefined, false, "sk_test_abc"), null);
  assert.equal(billingProvider("paymongo", undefined, true, "sk_test_abc"), "paymongo");
  assert.equal(billingProvider("paymongo", "1", false, "sk_test_abc"), "paymongo");
  assert.equal(billingProvider("paymongo", "1", true, undefined), null);
  assert.equal(billingProvider("paymongo", "1", true, "pk_test_abc"), null);
  assert.equal(billingProvider("simulated", undefined, false, "sk_live_abc"), null);
});

test("a coming plan change applies only when the renewal was charged at the new plan's price", () => {
  const s = sub({ plan: "max", cycle: "month", next: { plan: "pro", cycle: "year" } });
  assert.deepEqual(planForRenewal(s, 2990), { plan: "pro", cycle: "year" });
  assert.deepEqual(planForRenewal(s, 999), { plan: "max", cycle: "month" });
  assert.deepEqual(planForRenewal(sub({ plan: "pro", cycle: "month" }), 299), { plan: "pro", cycle: "month" });
});

test("a renewal records the plan PayMongo actually charged for, even after a change was called off", () => {
  // Pro monthly -> Pro yearly, then "Keep Pro instead" after PayMongo already drafted the yearly invoice.
  assert.deepEqual(planForRenewal(sub({ plan: "pro", cycle: "month", next: null }), 2990), { plan: "pro", cycle: "year" });
  assert.deepEqual(planForRenewal(sub({ plan: "max", cycle: "month", next: null }), 299), { plan: "pro", cycle: "month" });
  // An amount that matches no price keeps the subscription's own plan.
  assert.deepEqual(planForRenewal(sub({ plan: "max", cycle: "month", next: { plan: "pro", cycle: "year" } }), 123), { plan: "max", cycle: "month" });
});

test("Pay now on a past-due PayMongo plan pays its open renewal instead of starting another subscription", () => {
  const pd = sub({ provider: "paymongo", status: "past_due", plan: "pro", cycle: "month" });
  assert.equal(payOpenInvoice(pd, "pro", "month"), true);
  assert.equal(payOpenInvoice(pd, "max", "month"), false);
  assert.equal(payOpenInvoice({ ...pd, status: "active" }, "pro", "month"), false);
  assert.equal(payOpenInvoice({ ...pd, provider: "simulated" }, "pro", "month"), false);
  assert.equal(payOpenInvoice(null, "pro", "month"), false);
});

test("a subscription's first payment is still recognised when the same payment comes again", () => {
  const s = sub();
  assert.equal(isFirstPayment([], s.id, "inv_1"), true);
  const first = per("pro", NOV1, DEC1, s.id, { reference: "inv_1" });
  assert.equal(isFirstPayment([first], s.id, "inv_1"), true);
  assert.equal(isFirstPayment([first], s.id, "inv_2"), false);
  assert.equal(isFirstPayment([first, per("pro", DEC1, "2027-01-01T00:00:00Z", s.id, { reference: "inv_2" })], s.id, "inv_2"), false);
  assert.equal(isFirstPayment([{ ...first, voidedAt: 1 }], s.id, "inv_2"), true);
  assert.equal(isFirstPayment([per("pro", NOV1, DEC1, "other", { reference: "x" })], s.id, "inv_1"), true);
});

test("cancelling PayMongo's auto-renew close to the charge happens at once", () => {
  const now = t(NOV1), h = 3_600_000;
  assert.equal(cancelNow("paymongo", now + 35 * h, now), true);
  assert.equal(cancelNow("paymongo", now + 37 * h, now), false);
  assert.equal(cancelNow("paymongo", null, now), true);
  assert.equal(cancelNow("simulated", now + h, now), false);
  // PayMongo already announced the next charge: waiting for another notice would miss it.
  assert.equal(cancelNow("paymongo", now + 30 * 24 * h, now, now - h), true);
  assert.equal(cancelNow("paymongo", now + 30 * 24 * h, now, null), false);
});

test("auto-renew comes from the subscription paying now", () => {
  assert.deepEqual(renewalOf(null), { autoRenew: false, pastDue: false, hasSubscription: false });
  assert.deepEqual(renewalOf(sub()), { autoRenew: true, pastDue: false, hasSubscription: true });
  assert.deepEqual(renewalOf(sub({ cancelAtPeriodEnd: true })), { autoRenew: false, pastDue: false, hasSubscription: true });
  assert.deepEqual(renewalOf(sub({ status: "past_due" })), { autoRenew: false, pastDue: true, hasSubscription: true });
});

test("after a price change, a renewal at an old price still records the right plan", () => {
  // Old PayMongo plans keep charging their old prices: Pro monthly was 249, Pro yearly 2490.
  const known = [{ plan: "pro" as const, cycle: "month" as const, amountPhp: 249 }, { plan: "pro" as const, cycle: "year" as const, amountPhp: 2490 }];
  assert.deepEqual(planForRenewal(sub({ plan: "pro", cycle: "month" }), 249, known), { plan: "pro", cycle: "month" });
  assert.deepEqual(planForRenewal(sub({ plan: "max", cycle: "month", next: { plan: "pro", cycle: "year" } }), 2490, known), { plan: "pro", cycle: "year" });
  assert.deepEqual(planForRenewal(sub({ plan: "max", cycle: "month" }), 2490, known), { plan: "pro", cycle: "year" });
  assert.deepEqual(planForRenewal(sub({ plan: "max", cycle: "month" }), 777, known), { plan: "max", cycle: "month" });
});

test("PayMongo's next charge: one cycle after the last, never in the past", () => {
  const nov29 = t("2026-11-29T02:00:00Z");
  assert.equal(nextChargeAt(null, nov29, "month", nov29), t("2026-12-29T02:00:00Z"));
  assert.equal(nextChargeAt(t("2026-12-29T02:00:00Z"), nov29, "month", t("2026-12-29T03:00:00Z")), t("2027-01-29T02:00:00Z"));
  // Paid late after retries: the schedule stays on its day.
  assert.equal(nextChargeAt(t("2026-12-29T02:00:00Z"), nov29, "month", t("2027-01-01T00:00:00Z")), t("2027-01-29T02:00:00Z"));
  // A stale date is moved past the payment.
  assert.equal(nextChargeAt(t("2026-10-29T02:00:00Z"), nov29, "month", t("2026-12-30T00:00:00Z")), t("2027-01-29T02:00:00Z"));
  assert.equal(nextChargeAt(null, nov29, "year", nov29), t("2027-11-29T02:00:00Z"));
  // The same payment handled twice: the date already moved on, so it stays.
  assert.equal(nextChargeAt(t("2027-01-29T02:00:00Z"), nov29, "month", t("2026-12-29T03:00:00Z")), t("2027-01-29T02:00:00Z"));
});

test("a PayMongo plan change lands at the next charge, or the one after if that invoice is already drafted", () => {
  const charge = t("2026-12-29T02:00:00Z");
  assert.equal(changeDate(sub({ provider: "paymongo", nextChargeAt: charge }), 0), charge);
  assert.equal(changeDate(sub({ provider: "paymongo", nextChargeAt: charge, renewalNoticeAt: charge - 864e5 }), 0), t("2027-01-29T02:00:00Z"));
  assert.equal(changeDate(sub({ provider: "paymongo" }), 123), 123);
});

test("the hourly check asks PayMongo about a renewal that's due but not recorded", () => {
  const now = t(DEC1), h = 3_600_000;
  const s1 = sub({ provider: "paymongo", status: "active", nextChargeAt: now - 2 * h });
  assert.equal(recheckRenewal(s1, null, now), true);
  assert.equal(recheckRenewal({ ...s1, nextChargeAt: now - 30 * 60_000 }, null, now), false);
  assert.equal(recheckRenewal({ ...s1, nextChargeAt: now + h }, null, now), false);
  assert.equal(recheckRenewal({ ...s1, status: "past_due" }, null, now), true);
  assert.equal(recheckRenewal({ ...s1, status: "canceled" }, null, now), false);
  assert.equal(recheckRenewal({ ...s1, provider: "simulated" }, null, now), false);
  assert.equal(recheckRenewal({ ...s1, nextChargeAt: null }, now - 2 * h, now), true);
  assert.equal(recheckRenewal({ ...s1, nextChargeAt: null }, null, now), false);
});

test("two checkouts paid at once: the newer one keeps auto-renew", () => {
  const now = t(DEC1);
  const older = sub({ createdAt: now - 60_000, startsAt: now - 60_000 }), newer = sub({ createdAt: now, startsAt: now });
  assert.equal(keepsOnFirstPayment(older, newer, now), true); // the older one's payment leaves the newer, already paid one alone
  assert.equal(keepsOnFirstPayment(newer, older, now), false); // the newer one's payment replaces the older
  assert.equal(keepsOnFirstPayment(older, { ...newer, status: "pending" }, now), false); // an unpaid checkout is replaced
  assert.equal(keepsOnFirstPayment(older, { ...newer, startsAt: now + 864e5 }, now), false); // a change scheduled for later is replaced
});

test("a cancelled PayMongo auto-renew is stopped once its charge is near, notice or not", () => {
  const now = t(NOV1), h = 3_600_000;
  const marked = sub({ provider: "paymongo", cancelAtPeriodEnd: true });
  assert.equal(mustStopNow(marked, now + 30 * h, now), true);
  assert.equal(mustStopNow(marked, now + 40 * h, now), false);
  assert.equal(mustStopNow(marked, null, now), true);
  assert.equal(mustStopNow({ ...marked, status: "past_due" }, now + h, now), true);
  assert.equal(mustStopNow({ ...marked, cancelAtPeriodEnd: false }, now + h, now), false);
  assert.equal(mustStopNow({ ...marked, status: "canceled" }, now + h, now), false);
  assert.equal(mustStopNow({ ...marked, status: "pending" }, now + h, now), false);
  assert.equal(mustStopNow({ ...marked, provider: "simulated" }, now + h, now), false);
  // PayMongo's own charge date counts, not the end of the paid time (they differ when paid during free time).
  assert.equal(mustStopNow({ ...marked, nextChargeAt: now + 10 * h }, now + 20 * 24 * h, now), true);
  assert.equal(mustStopNow({ ...marked, nextChargeAt: now + 20 * 24 * h }, now + 10 * h, now), false);
  // A renewal notice that already came: stop now.
  assert.equal(mustStopNow({ ...marked, nextChargeAt: now + 20 * 24 * h, renewalNoticeAt: now - h }, null, now), true);
});

test("the hourly check asks PayMongo about unpaid checkouts older than an hour", () => {
  const now = t(DEC1), h = 3_600_000;
  const pending = sub({ provider: "paymongo", status: "pending", createdAt: now - 2 * h });
  assert.equal(recheckCheckout(pending, now), true);
  assert.equal(recheckCheckout({ ...pending, createdAt: now - 30 * 60_000 }, now), false);
  assert.equal(recheckCheckout({ ...pending, status: "active" }, now), false);
  assert.equal(recheckCheckout({ ...pending, provider: "simulated" }, now), false);
});
