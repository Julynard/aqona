// Applies what a payment provider tells us (already checked and turned into a BillingEvent) to the shop's
// subscriptions and paid periods. Each event is stored once by its id first, so a repeat changes nothing.

import { periodsOf, insertPeriod } from "../periods.ts";
import { nextStatus, periodForPayment } from "./rules.ts";
import type { BillingEvent, Provider, Subscription } from "./rules.ts";
import { recordEvent, setSubscription, subscriptionByRef, subscriptionsOf } from "./store.ts";
import { simulated } from "./simulated.ts";

/** The provider's own calls (cancel / resume at the provider). Only the simulated one exists so far. */
const providers: Record<Provider, typeof simulated | null> = { simulated, paymongo: null };

const replaceable = (s: Subscription, at: number): boolean => (s.status === "pending" || s.status === "active" || s.status === "past_due") && s.startsAt <= at;

export async function applyBillingEvent(env: Env, provider: Provider, ev: BillingEvent, now = Date.now()): Promise<"applied" | "duplicate" | "unknown"> {
  const db = env.DB;
  if (!(await recordEvent(db, provider, ev, now))) return "duplicate";
  const sub = await subscriptionByRef(db, provider, ev.subRef);
  if (!sub) { console.log(`billing: unknown subscription ${provider} ${ev.subRef}`); return "unknown"; }
  const api = providers[provider];

  if (ev.type === "payment.paid") {
    const periods = await periodsOf(db, sub.workspaceId);
    const first = !periods.some((p) => p.voidedAt === null && p.subscriptionId === sub.id);
    const dates = periodForPayment(periods, sub, ev.paidAt);
    // A payment id is recorded once (unique per method); a repeat is ignored.
    await insertPeriod(db, {
      workspaceId: sub.workspaceId, plan: sub.plan, cycle: sub.cycle, ...dates, amountPhp: ev.amountPhp, method: provider,
      reference: ev.paymentId, note: null, recordedBy: provider, subscriptionId: sub.id,
    }, now);
    // An upgrade or a fresh payment replaces whatever subscription was paying before (no double charging).
    if (first) {
      for (const o of await subscriptionsOf(db, sub.workspaceId)) {
        if (o.id === sub.id || !replaceable(o, ev.paidAt)) continue;
        await api?.cancel(o.providerRef, false);
        await setSubscription(db, o.id, { status: "canceled", cancelAtPeriodEnd: false }, now);
      }
    }
  }

  // A subscription that starts later was confirmed: the one paying now stops renewing at its end (downgrade).
  if (ev.type === "subscription.activated") {
    for (const o of await subscriptionsOf(db, sub.workspaceId)) {
      if (o.id === sub.id || !(o.status === "active" || o.status === "past_due") || o.startsAt > now) continue;
      await api?.cancel(o.providerRef, true);
      await setSubscription(db, o.id, { cancelAtPeriodEnd: true }, now);
    }
  }

  await setSubscription(db, sub.id, { status: nextStatus(sub.status, ev.type), ...(ev.type === "subscription.canceled" ? { cancelAtPeriodEnd: false } : {}) }, now);
  return "applied";
}
