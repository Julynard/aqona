// Subscription rules, pure: what a payment buys, how a subscription's status moves, and what a plan change means.
// Spec: docs/superpowers/specs/2026-11-28-plan-periods-design.md (rules 1-7, "How a shop pays").

import { GRACE_MS, addCycle, nextPeriod, planState } from "../plan-state.ts";
import type { PaidPlan, PlanPeriod, PlanState } from "../plan-state.ts";
import { PRICES } from "../plans.ts";
import type { Plan } from "../plans.ts";

export type Provider = "simulated" | "paymongo";
export type SubStatus = "pending" | "active" | "past_due" | "canceled" | "ended";

/** One auto-renew agreement with a payment provider (table billing_subscription). */
export interface Subscription {
  id: string; workspaceId: string; provider: Provider; providerRef: string; plan: PaidPlan; cycle: "month" | "year";
  status: SubStatus; cancelAtPeriodEnd: boolean; startsAt: number; createdAt: number;
  /** A plan change PayMongo applies at the next renewal (it can't start a subscription later). */
  next?: { plan: PaidPlan; cycle: "month" | "year" } | null;
  /** When the provider last announced the next charge (PayMongo's invoice notice); cleared when a payment comes. */
  renewalNoticeAt?: number | null;
  /** When the provider charges next (PayMongo bills from the day of the first payment, whatever the paid time). */
  nextChargeAt?: number | null;
}

/** What a provider tells us, in one shape for every provider. */
export type BillingEvent =
  | { id: string; type: "payment.paid"; subRef: string; paymentId: string; amountPhp: number; paidAt: number }
  | { id: string; type: "payment.failed"; subRef: string }
  | { id: string; type: "subscription.activated" | "subscription.canceled" | "subscription.ended"; subRef: string }
  // The provider is about to charge the next renewal (PayMongo: next invoice created): last chance to stop it.
  | { id: string; type: "renewal.upcoming"; subRef: string; invoiceId?: string };

const RANK: Record<Plan, number> = { free: 0, pro: 1, max: 2 };

/**
 * Dates a successful payment buys. A renewal continues the subscription's own schedule (from its last end, unless
 * paid after grace). A first payment for a higher plan than the one in use starts now (upgrade). Anything else
 * follows rule 2 from the subscription's start: continue the shop's schedule if within grace, else start that day.
 */
export function periodForPayment(periods: readonly (PlanPeriod & { subscriptionId?: string | null })[], sub: Subscription, paidAt: number): { startsAt: number; endsAt: number } {
  const own = periods.filter((p) => p.voidedAt === null && p.subscriptionId === sub.id);
  let startsAt: number;
  if (own.length) {
    const last = Math.max(...own.map((p) => p.endsAt));
    startsAt = paidAt < last + GRACE_MS ? last : paidAt;
  } else {
    const now = planState(periods, paidAt);
    startsAt = now.status !== "free" && RANK[sub.plan] > RANK[now.plan] ? paidAt : nextPeriod(periods, sub.cycle, Math.max(paidAt, sub.startsAt)).startsAt;
  }
  return { startsAt, endsAt: addCycle(startsAt, sub.cycle) };
}

export function nextStatus(status: SubStatus, type: BillingEvent["type"]): SubStatus {
  switch (type) {
    case "payment.paid": return status === "canceled" || status === "ended" ? status : "active";
    case "payment.failed": return status === "active" ? "past_due" : status;
    case "subscription.activated": return status === "pending" ? "active" : status;
    case "subscription.canceled": return "canceled";
    case "subscription.ended": return "ended";
    case "renewal.upcoming": return status;
  }
}

const newest = (subs: Subscription[]): Subscription | null => subs.reduce<Subscription | null>((a, b) => (!a || b.createdAt > a.createdAt ? b : a), null);

/** The subscription paying for the shop now: newest active or past-due one that has started. */
export function currentSubscription(subs: readonly Subscription[], now: number): Subscription | null {
  return newest(subs.filter((s) => (s.status === "active" || s.status === "past_due") && s.startsAt <= now));
}

/** A confirmed subscription that starts later (a downgrade or change of cycle at the end of the paid time). */
export function scheduledSubscription(subs: readonly Subscription[], now: number): Subscription | null {
  return newest(subs.filter((s) => s.status === "active" && s.startsAt > now));
}

/**
 * What choosing `plan`/`cycle` means. new: pay now (Free, or grace: the period still continues the schedule).
 * upgrade: higher plan, starts now. resume: it's the plan being cancelled, turn auto-renew back on instead.
 * same: already on it. schedule: lower plan, other cycle, or no subscription yet: starts when paid time ends.
 */
export type ChangeKind = "new" | "upgrade" | "schedule" | "resume" | "same";
export function changeKind(state: PlanState, current: Subscription | null, plan: PaidPlan, cycle: "month" | "year"): ChangeKind {
  if (state.status === "free" || state.status === "grace") return "new";
  if (RANK[plan] > RANK[state.plan]) return "upgrade";
  if (current && current.plan === plan && current.cycle === cycle) return current.cancelAtPeriodEnd ? "resume" : "same";
  return "schedule";
}

/**
 * Which payment provider this person may use. Simulated (test) payments: everyone only when PAYMENT_TEST_EVERYONE
 * is "1" (set in local .dev.vars, never on the live site), otherwise only Aqona's own people, so nobody gets free
 * Pro on the live site.
 */
export function billingProvider(setting: string | undefined, testEveryone: string | undefined, superadmin: boolean, paymongoKey?: string): Provider | null {
  const tester = testEveryone === "1" || superadmin;
  if (setting === "simulated") return tester ? "simulated" : null;
  // PayMongo with a live key takes real money from everyone; with a test key it's a test for the same people.
  if (setting === "paymongo") return paymongoKey?.startsWith("sk_live_") || (paymongoKey?.startsWith("sk_test_") && tester) ? "paymongo" : null;
  return null;
}

/** A price a plan had when a provider plan was made for it (PayMongo plans keep their price). */
export interface KnownPrice { plan: PaidPlan; cycle: "month" | "year"; amountPhp: number }

/**
 * The plan a renewal paid for, from the amount charged. PayMongo's notices don't say which plan an invoice was for,
 * and a plan change (or calling one off) only reaches invoices drafted after it, so the amount is what counts:
 * the coming plan's price, else the subscription's own, else any plan with that price. Nothing matching: its own.
 */
export function planForRenewal(sub: Subscription, amountPhp: number, known: readonly KnownPrice[] = []): { plan: PaidPlan; cycle: "month" | "year" } {
  const cycles = ["month", "year"] as const;
  const options = [...(sub.next ? [sub.next] : []), { plan: sub.plan, cycle: sub.cycle },
    ...(["pro", "max"] as const).flatMap((plan) => cycles.map((cycle) => ({ plan, cycle })))];
  // Today's price, or any price this plan had when a provider plan was made for it (old subscriptions keep theirs).
  const costs = (o: { plan: PaidPlan; cycle: "month" | "year" }) =>
    PRICES[o.plan][o.cycle] === amountPhp || known.some((k) => k.plan === o.plan && k.cycle === o.cycle && k.amountPhp === amountPhp);
  const hit = options.find(costs);
  if (!hit) console.log(`billing: renewal of ${amountPhp} matches no price; keeping ${sub.plan}/${sub.cycle}`);
  return hit ? { plan: hit.plan, cycle: hit.cycle } : { plan: sub.plan, cycle: sub.cycle };
}

/** "Pay now" on a PayMongo plan whose renewal failed: pay that open renewal, never a second subscription. */
export function payOpenInvoice(current: Subscription | null, plan: PaidPlan, cycle: "month" | "year"): boolean {
  return !!current && current.provider === "paymongo" && current.status === "past_due" && current.plan === plan && current.cycle === cycle;
}

/**
 * Whether this payment is the subscription's first. Also true when the same first payment comes again (a retry
 * after a failure partway), so the steps that follow a first payment are never skipped.
 */
export function isFirstPayment(periods: readonly { subscriptionId?: string | null; reference?: string | null; voidedAt: number | null; startsAt: number }[], subId: string, paymentId: string): boolean {
  const own = periods.filter((p) => p.voidedAt === null && p.subscriptionId === subId);
  if (!own.length) return true;
  return own.reduce((a, b) => (b.startsAt < a.startsAt ? b : a)).reference === paymentId;
}

/** PayMongo announces a renewal about a day ahead; closer than this, a cancel can't wait for that notice. */
export const NOTICE_MS = 36 * 3_600_000;
/**
 * Whether "Cancel auto-renew" must cancel at the provider now instead of at the next renewal notice: the notice
 * already came (PayMongo charges next), or the end is too close to wait for it.
 */
export function cancelNow(provider: Provider, endsAt: number | null, now: number, renewalNoticeAt: number | null = null): boolean {
  return provider === "paymongo" && (renewalNoticeAt !== null || endsAt === null || endsAt - now < NOTICE_MS);
}

/** Auto-renew as the owner sees it, from the subscription paying now (banners and the plan chip). */
export function renewalOf(current: Subscription | null): { autoRenew: boolean; pastDue: boolean; hasSubscription: boolean } {
  return { autoRenew: !!current && current.status === "active" && !current.cancelAtPeriodEnd, pastDue: current?.status === "past_due", hasSubscription: !!current };
}

/**
 * Whether a cancelled PayMongo auto-renew must be stopped at PayMongo now: its charge (the end of its own paid time)
 * is near. The hourly check uses this, so a missed renewal notice can't lead to one more charge.
 */
export function mustStopNow(sub: Subscription, ownEndsAt: number | null, now: number): boolean {
  return sub.cancelAtPeriodEnd && (sub.status === "active" || sub.status === "past_due") &&
    cancelNow(sub.provider, sub.nextChargeAt ?? ownEndsAt, now, sub.renewalNoticeAt ?? null);
}

/**
 * PayMongo's next charge after a payment: one cycle after the charge this payment was for (or after the
 * subscription's start for the first), moved on until it's after the payment. Safe to run twice for one payment.
 */
export function nextChargeAt(prev: number | null, anchor: number, cycle: "month" | "year", paidAt: number): number {
  // Already well after this payment: it was counted before (the same payment handled again).
  if (prev !== null && prev > paidAt + 2 * 86_400_000) return prev;
  let next = addCycle(prev ?? anchor, cycle);
  while (next <= paidAt) next = addCycle(next, cycle);
  return next;
}

/** When a PayMongo plan change takes effect: the next charge, or the one after if that invoice is already drafted. */
export function changeDate(sub: Subscription, fallback: number): number {
  if (sub.nextChargeAt == null) return fallback;
  return sub.renewalNoticeAt != null ? addCycle(sub.nextChargeAt, sub.cycle) : sub.nextChargeAt;
}

/** Whether the hourly check should ask PayMongo about a renewal that was due over an hour ago but isn't recorded. */
export function recheckRenewal(sub: Subscription, ownEndsAt: number | null, now: number): boolean {
  const due = sub.nextChargeAt ?? ownEndsAt;
  return sub.provider === "paymongo" && (sub.status === "active" || sub.status === "past_due") && due !== null && due <= now - 3_600_000;
}

/**
 * Whether a subscription's first payment leaves `other` alone. A first payment replaces every other subscription,
 * except a newer one that's already paid and running: when two checkouts are paid at once, the newer one keeps
 * auto-renew instead of each cancelling the other.
 */
export function keepsOnFirstPayment(paid: Subscription, other: Subscription, now: number): boolean {
  return other.createdAt > paid.createdAt && other.status !== "pending" && other.startsAt <= now;
}

/** Whether the hourly check should ask PayMongo about this unpaid checkout (it had an hour to be paid). */
export function recheckCheckout(sub: Subscription, now: number): boolean {
  return sub.provider === "paymongo" && sub.status === "pending" && sub.createdAt <= now - 3_600_000;
}
