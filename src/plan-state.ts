// A shop's plan, worked out from its paid periods (table plan_period) on every request that needs it.
// Nothing flips a field at night, so the plan can never drift from the payment records.
// Rules (docs/superpowers/specs/2026-11-28-plan-periods-design.md): the highest plan covering now wins;
// 7 days of grace after the last paid time ends; then Free until the shop pays again.

import type { Plan } from "./plans.ts";
import { zonedParts, zonedTimeToUtc } from "./reset-time.ts";

export type PaidPlan = "pro" | "max";
export type Cycle = "month" | "year" | "custom";
export type Method = "paymongo" | "simulated" | "manual" | "comp";

export interface PlanPeriod { id: string; plan: PaidPlan; cycle: Cycle; startsAt: number; endsAt: number; amountPhp: number; method: Method; voidedAt: number | null }

export interface PlanState {
  /** The plan whose limits apply now. */
  plan: Plan;
  status: "free" | "active" | "grace";
  /** End (exclusive) of the paid time that covers now, or that ended most recently while in grace. */
  endsAt: number | null;
  graceEndsAt: number | null;
  /** Active and ending within REMIND_MS. */
  renewSoon: boolean;
  /** The paid time ends with free time we gave (method "comp"), not a payment. */
  comp: boolean;
}

const DAY_MS = 86_400_000;
export const GRACE_MS = 7 * DAY_MS;
export const REMIND_MS = 7 * DAY_MS;
/** Month lengths and the dates shown to people use one zone for billing. */
export const BILLING_TZ = "Asia/Manila";
/** The Manila date of `ms`, as YYYY-MM-DD. */
export function manilaDay(ms: number): string {
  const p = zonedParts(ms, BILLING_TZ);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

const RANK: Record<PaidPlan, number> = { pro: 1, max: 2 };
const higher = (a: PaidPlan, b: PaidPlan): PaidPlan => (RANK[b] > RANK[a] ? b : a);
const live = (periods: readonly PlanPeriod[]): PlanPeriod[] => periods.filter((x) => x.voidedAt === null);

export function planState(periods: readonly PlanPeriod[], now: number): PlanState {
  const ps = live(periods);
  const covering = ps.filter((x) => x.startsAt <= now && now < x.endsAt);
  if (covering.length) {
    const plan = covering.map((x) => x.plan).reduce(higher);
    // Follow periods that start before the current end (back-to-back renewals, scheduled free time).
    let last = covering.reduce((a, b) => (b.endsAt > a.endsAt ? b : a));
    for (let grew = true; grew;) {
      grew = false;
      for (const x of ps) if (x.startsAt <= last.endsAt && x.endsAt > last.endsAt) { last = x; grew = true; }
    }
    const endsAt = last.endsAt;
    return { plan, status: "active", endsAt, graceEndsAt: endsAt + GRACE_MS, renewSoon: endsAt - now <= REMIND_MS, comp: last.method === "comp" };
  }
  const ended = ps.filter((x) => x.endsAt <= now);
  if (ended.length) {
    const endsAt = Math.max(...ended.map((x) => x.endsAt));
    if (now < endsAt + GRACE_MS) {
      const atEnd = ended.filter((x) => x.endsAt === endsAt);
      const plan = atEnd.map((x) => x.plan).reduce(higher);
      const from = atEnd.find((x) => x.plan === plan)!;
      return { plan, status: "grace", endsAt, graceEndsAt: endsAt + GRACE_MS, renewSoon: false, comp: from.method === "comp" };
    }
  }
  return { plan: "free", status: "free", endsAt: null, graceEndsAt: null, renewSoon: false, comp: false };
}

/** One calendar month or year later in Asia/Manila, same time of day; the day is clamped (Jan 31 + 1 month = Feb 28/29). */
export function addCycle(startMs: number, cycle: "month" | "year"): number {
  const p = zonedParts(startMs, BILLING_TZ);
  let year = p.year, month = p.month + (cycle === "month" ? 1 : 0);
  if (cycle === "year") year += 1;
  if (month > 12) { month -= 12; year += 1; }
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(p.day, lastDay);
  // zonedTimeToUtc works in whole minutes; keep the seconds and milliseconds.
  return zonedTimeToUtc(year, month, day, p.hour, p.minute, BILLING_TZ) + (startMs - Math.floor(startMs / 60_000) * 60_000);
}

const latestEnd = (periods: readonly PlanPeriod[]): number | undefined => {
  const ps = live(periods);
  return ps.length ? Math.max(...ps.map((x) => x.endsAt)) : undefined;
};

/** Default dates for a payment made at `paidAt`: before grace ends it continues the schedule, after it starts that day. */
export function nextPeriod(periods: readonly PlanPeriod[], cycle: "month" | "year", paidAt: number): { startsAt: number; endsAt: number } {
  const last = latestEnd(periods);
  const startsAt = last !== undefined && paidAt < last + GRACE_MS ? last : paidAt;
  return { startsAt, endsAt: addCycle(startsAt, cycle) };
}

/** Free time starts after any paid time still ahead; it never covers grace days already passed. */
export function compPeriod(periods: readonly PlanPeriod[], days: number, now: number): { startsAt: number; endsAt: number } {
  const startsAt = Math.max(now, latestEnd(periods) ?? now);
  return { startsAt, endsAt: startsAt + days * DAY_MS };
}
