// Plan limits, in one place. null = no limit. Counters and people are enforced (src/app-api.ts, src/team.ts, and
// src/over-limit.ts after a paid plan ends); paid features are checked per page. softTicketsPerDay is an allowance,
// not a wall: customers keep getting numbers (up to MAX_TICKETS_PER_DAY); staff and the owner get a nudge past it (src/ticket-allowance.ts).

export type Plan = "free" | "pro" | "max";
export const PLANS: readonly Plan[] = ["free", "pro", "max"];
export const isPlan = (v: unknown): v is Plan => typeof v === "string" && (PLANS as readonly string[]).includes(v);

/** promos: how many promo posters customers and the TV see (extra ones stay saved, paused).
 * windows: serving windows per counter (src/windows.ts); extra ones stay saved, paused. */
export interface Limits { queues: number; people: number | null; softTicketsPerDay: number | null; promos: number; windows: number }

export const FREE_LIMITS: Readonly<Limits> = Object.freeze({ queues: 1, people: 3, softTicketsPerDay: 300, promos: 1, windows: 1 });
// Free: 1 window per counter. Pro: up to 5 counters with up to 5 windows each, owner + 5 staff, up to 999 tickets a day per counter (MAX_TICKETS_PER_DAY, every plan). Max: up to 10 counters with up to 10 windows each, unlimited staff.
export const PRO_LIMITS: Readonly<Limits> = Object.freeze({ queues: 5, people: 6, softTicketsPerDay: null, promos: 3, windows: 5 });
export const MAX_LIMITS: Readonly<Limits> = Object.freeze({ queues: 10, people: null, softTicketsPerDay: null, promos: 3, windows: 10 });

/** Prices in pesos (PHP), monthly and yearly. Pages that print prices are checked against these by test/seo.test.ts. */
export const PRICES: Readonly<Record<Plan, { month: number; year: number }>> = Object.freeze({
  free: { month: 0, year: 0 }, pro: { month: 299, year: 2990 }, max: { month: 999, year: 9990 },
});

/** Limits for a workspace's plan. Unknown or missing plans get the Free limits. */
export function limitsFor(plan: string | null | undefined): Readonly<Limits> {
  return plan === "max" ? MAX_LIMITS : plan === "pro" ? PRO_LIMITS : FREE_LIMITS;
}
