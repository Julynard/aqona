// What happens when a shop has more than its current plan allows (Free after a paid plan ends, or Pro after
// Max): the oldest counters and the owner plus the oldest staff keep working, the rest are paused.
// Nothing is deleted; paying again turns everything back on at the next request. Also the owner's banner text.

import type { Role } from "./access.ts";
import { BILLING_TZ } from "./plan-state.ts";
import type { PlanState } from "./plan-state.ts";

/** Counters after the first `limit` (oldest first) are paused: no new customers can join them. */
export function pausedQueueIds(queues: readonly { id: string; created_at: number }[], limit: number): Set<string> {
  const sorted = [...queues].sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return new Set(sorted.slice(limit).map((q) => q.id));
}

/** Team members over the plan's people limit: the owner always keeps a seat, then the oldest staff. null = no limit. */
export function overLimitUserIds(members: readonly { userId: string; role: string; createdAt: string }[], people: number | null): Set<string> {
  if (people === null) return new Set();
  const sorted = [...members].sort((a, b) =>
    Number(b.role === "owner") - Number(a.role === "owner") || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) || (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
  return new Set(sorted.slice(people).map((m) => m.userId));
}

/** Staff over the limit can sign in but can't use any counter. Owners and Aqona's own people never are. */
export function staffPaused(role: Role | null, userId: string, overLimit: ReadonlySet<string>): boolean {
  return (role === "admin" || role === "member") && overLimit.has(userId);
}

const DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: BILLING_TZ });
/** "Dec 5", in Asia/Manila. */
export const shortDate = (ms: number): string => DATE.format(ms);

const LABEL = { free: "Free", pro: "Pro", max: "Max" } as const;

/** The shop's auto-renew, when it has a subscription: on, off (cancelled at period end), or a renewal failed. */
export interface Renewal { autoRenew: boolean; pastDue: boolean; hasSubscription: boolean }

/** The owner's warning, or null when there's nothing to say. Auto-renew on: no warning, it renews by itself. */
export function planBanner(s: PlanState, pausedCount: number, renew?: Renewal): string | null {
  const L = LABEL[s.plan];
  const what = s.comp ? `Your free ${L} time` : `Your ${L} plan`;
  if (s.status === "active" && renew?.autoRenew) return null;
  if (s.status === "active" && s.renewSoon && s.endsAt !== null) {
    if (s.comp) return `${what} ends on ${shortDate(s.endsAt)}.`;
    return `${what} ends on ${shortDate(s.endsAt)}. ${renew?.hasSubscription ? "Turn auto-renew back on to keep it." : "Renew to keep it."}`;
  }
  if (s.status === "grace" && renew?.pastDue && s.graceEndsAt !== null) return `We couldn't charge your card for ${L}. Update it by ${shortDate(s.graceEndsAt)}, or extra counters pause.`;
  if (s.status === "grace" && s.endsAt !== null && s.graceEndsAt !== null) return `${what} ended on ${shortDate(s.endsAt)}. Renew by ${shortDate(s.graceEndsAt)}, or extra counters pause.`;
  if (s.status === "free" && pausedCount > 0) return `You're on Free. ${pausedCount === 1 ? "1 counter is" : `${pausedCount} counters are`} paused.`;
  return null;
}

/** Text of the plan chip in the top bar. */
export function planChip(s: PlanState, renew?: Renewal): string {
  const L = LABEL[s.plan];
  if (s.status === "free") return "Free plan";
  if (s.status === "active" && renew?.autoRenew) return `${L} plan`;
  if ((s.renewSoon || s.status === "grace") && s.endsAt !== null) return `${L} · ends ${shortDate(s.endsAt)}`;
  return `${L} plan`;
}
