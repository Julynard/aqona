// Applies what a payment provider tells us (already checked and turned into a BillingEvent) to the shop's
// subscriptions and paid periods. An event already handled is skipped. The event is marked handled only after
// everything succeeded, so a provider's retry after a failure partway is handled again; that's safe because a
// payment id is recorded once (unique per method) and every other step can run twice.

import { periodsOf, insertPeriod } from "../periods.ts";
import { nextStatus, periodForPayment } from "./rules.ts";
import type { BillingEvent, Provider, Subscription } from "./rules.ts";
import { eventSeen, recordEvent, setSubscription, subscriptionByRef, subscriptionsOf } from "./store.ts";
import { simulated } from "./simulated.ts";

/** The provider's own calls (cancel / resume at the provider). null = this build can't reach that provider yet. */
const PROVIDERS: Record<Provider, typeof simulated | null> = { simulated, paymongo: null };
export const providerApi = (p: Provider): typeof simulated | null => PROVIDERS[p];

const live = (s: Subscription): boolean => s.status === "pending" || s.status === "active" || s.status === "past_due";

/** Cancels another subscription at its own provider, then in our database. Never only in our database. */
async function cancelOther(env: Env, o: Subscription, atPeriodEnd: boolean, now: number): Promise<void> {
  const api = providerApi(o.provider);
  if (!api) throw new Error(`billing: can't reach ${o.provider} to cancel ${o.providerRef}`);
  await api.cancel(o.providerRef, atPeriodEnd);
  await setSubscription(env.DB, o.id, atPeriodEnd ? { cancelAtPeriodEnd: true } : { status: "canceled", cancelAtPeriodEnd: false }, now);
}

export async function applyBillingEvent(env: Env, provider: Provider, ev: BillingEvent, now = Date.now()): Promise<"applied" | "duplicate" | "unknown"> {
  const db = env.DB;
  if (await eventSeen(db, provider, ev.id)) return "duplicate";
  const sub = await subscriptionByRef(db, provider, ev.subRef);
  if (!sub) { console.log(`billing: unknown subscription ${provider} ${ev.subRef}`); return "unknown"; }

  if (ev.type === "payment.paid") {
    const periods = await periodsOf(db, sub.workspaceId);
    const first = !periods.some((p) => p.voidedAt === null && p.subscriptionId === sub.id);
    const dates = periodForPayment(periods, sub, ev.paidAt);
    const r = await insertPeriod(db, {
      workspaceId: sub.workspaceId, plan: sub.plan, cycle: sub.cycle, ...dates, amountPhp: ev.amountPhp, method: provider,
      reference: ev.paymentId, note: null, recordedBy: provider, subscriptionId: sub.id,
    }, now);
    // The same payment twice (a repeat or two at once): recorded once, nothing else changes.
    if ("error" in r) { await recordEvent(db, provider, ev, now); return "duplicate"; }
    // A first payment replaces every other subscription: the one paying now, an unpaid checkout, and any change
    // scheduled for later (an upgrade or a fresh payment must never leave two plans renewing).
    if (first) for (const o of await subscriptionsOf(db, sub.workspaceId)) if (o.id !== sub.id && live(o)) await cancelOther(env, o, false, now);
  }

  // A subscription that starts later was confirmed (downgrade or change of cycle): the one paying now stops
  // renewing at its end, and an earlier scheduled change is replaced by this one.
  if (ev.type === "subscription.activated" && sub.status === "pending") {
    for (const o of await subscriptionsOf(db, sub.workspaceId)) {
      if (o.id === sub.id || !live(o)) continue;
      if (o.startsAt > now || o.status === "pending") await cancelOther(env, o, false, now);
      else if (!o.cancelAtPeriodEnd) await cancelOther(env, o, true, now);
    }
  }

  await setSubscription(db, sub.id, { status: nextStatus(sub.status, ev.type), ...(ev.type === "subscription.canceled" ? { cancelAtPeriodEnd: false } : {}) }, now);
  await recordEvent(db, provider, ev, now);
  return "applied";
}
