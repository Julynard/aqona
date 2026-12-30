// Applies what a payment provider tells us (already checked and turned into a BillingEvent) to the shop's
// subscriptions and paid periods. An event already handled is skipped. The event is marked handled only after
// everything succeeded, so a provider's retry after a failure partway is handled again; that's safe because a
// payment id is recorded once (unique per method) and every other step can run twice.

import { periodsOf, insertPeriod } from "../periods.ts";
import { isFirstPayment, keepsOnFirstPayment, mustStopNow, nextChargeAt, nextStatus, periodForPayment, planForRenewal, recheckCheckout, recheckRenewal } from "./rules.ts";
import type { BillingEvent, Provider, Subscription } from "./rules.ts";
import { eventSeen, paymentRecorded, pendingCheckouts, renewingSubscriptions, knownPrices, recordEvent, setSubscription, subscriptionByRef, subscriptionsOf } from "./store.ts";
import { PAYMONGO_TEST_NOTE, paymongoLive, paymongoOf, providerApi } from "./providers.ts";
import { PayMongoError } from "./paymongo.ts";

const live = (s: Subscription): boolean => s.status === "pending" || s.status === "active" || s.status === "past_due";

/** Cancels another subscription at its own provider, then in our database. Never only in our database. */
async function cancelOther(env: Env, o: Subscription, atPeriodEnd: boolean, now: number): Promise<void> {
  const api = providerApi(env, o.provider);
  if (!api) throw new Error(`billing: can't reach ${o.provider} to cancel ${o.providerRef}`);
  await api.cancel(o.providerRef, atPeriodEnd);
  await setSubscription(env.DB, o.id, atPeriodEnd ? { cancelAtPeriodEnd: true } : { status: "canceled", cancelAtPeriodEnd: false }, now);
}

/**
 * Saves the paid time of one payment. Two different payments for a shop at the same moment (say a renewal and an
 * upgrade): the second sees that the periods changed and works its dates out again, so it follows the first.
 */
async function recordPayment(env: Env, provider: Provider, sub: Subscription, ev: Extract<BillingEvent, { type: "payment.paid" }>, now: number) {
  const db = env.DB;
  for (let tries = 0; tries < 5; tries++) {
    const periods = await periodsOf(db, sub.workspaceId);
    // Also true when this first payment comes again after a failure partway, so the caller's next steps still run.
    const first = isFirstPayment(periods, sub.id, ev.paymentId);
    // The plan this renewal paid for, from the amount charged (PayMongo applies plan changes at the next cycle).
    const { plan, cycle } = first ? sub : planForRenewal(sub, ev.amountPhp, provider === "paymongo" ? await knownPrices(db, provider) : []);
    const r = await insertPeriod(db, {
      workspaceId: sub.workspaceId, plan, cycle, ...periodForPayment(periods, { ...sub, plan, cycle }, ev.paidAt), amountPhp: ev.amountPhp, method: provider,
      reference: ev.paymentId, note: provider === "paymongo" && !paymongoLive(env) ? PAYMONGO_TEST_NOTE : null, recordedBy: provider, subscriptionId: sub.id,
    }, now, periods);
    if (!("error" in r) || r.error === "duplicate") return { first, plan, cycle, r };
  }
  // Not marked as handled, so the provider's retry (or the hourly check) applies it.
  throw new Error(`billing: the shop's paid time kept changing, payment ${ev.paymentId} not recorded yet`);
}

export async function applyBillingEvent(env: Env, provider: Provider, ev: BillingEvent, now = Date.now()): Promise<"applied" | "duplicate" | "unknown"> {
  const db = env.DB;
  if (await eventSeen(db, provider, ev.id)) return "duplicate";
  const sub = await subscriptionByRef(db, provider, ev.subRef);
  if (!sub) { console.log(`billing: unknown subscription ${provider} ${ev.subRef}`); return "unknown"; }

  let repeat = false;
  let charge: number | undefined;
  if (ev.type === "payment.paid") {
    const { first, plan, cycle, r } = await recordPayment(env, provider, sub, ev, now);
    // The same payment twice (a repeat, two at once, or a retry after a failure partway): recorded once, but every
    // step below still runs (each is safe to repeat), so a retry finishes what the first try started.
    repeat = "error" in r;
    if (plan !== sub.plan || cycle !== sub.cycle) await setSubscription(db, sub.id, { plan, cycle, next: null }, now);
    // PayMongo bills from the first payment, not from the shop's paid time, so its next charge is kept separately.
    if (provider === "paymongo") charge = nextChargeAt(first ? null : sub.nextChargeAt ?? null, sub.createdAt, cycle, ev.paidAt);
    // A first payment replaces every other subscription: the one paying now, an unpaid checkout, and any change
    // scheduled for later (an upgrade or a fresh payment must never leave two plans renewing). A newer one that's
    // already paid stays (two checkouts paid at once: the newer keeps auto-renew).
    if (first) {
      for (const o of await subscriptionsOf(db, sub.workspaceId)) {
        if (o.id !== sub.id && live(o) && !keepsOnFirstPayment(sub, o, now)) await cancelOther(env, o, false, now);
      }
    }
  }

  // The provider is about to charge the next renewal. If the owner cancelled auto-renew, stop it now (PayMongo
  // can only cancel at once, so this is the latest moment that still keeps the paid time). Otherwise remember the
  // notice: a cancel after it can't wait for another one.
  if (ev.type === "renewal.upcoming") {
    // A notice about the first invoice, or about one already paid (arriving late or again), announces nothing.
    if (sub.status === "pending" || (ev.invoiceId && await paymentRecorded(db, provider, ev.invoiceId))) {
      await recordEvent(db, provider, ev, now);
      return "applied";
    }
    if (sub.cancelAtPeriodEnd && live(sub)) await cancelOther(env, sub, false, now);
    else await setSubscription(db, sub.id, { renewalNoticeAt: now }, now);
    await recordEvent(db, provider, ev, now);
    return "applied";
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

  await setSubscription(db, sub.id, {
    status: nextStatus(sub.status, ev.type),
    ...(ev.type === "subscription.canceled" ? { cancelAtPeriodEnd: false } : {}),
    ...(ev.type === "payment.paid" ? { renewalNoticeAt: null } : {}),
    ...(charge !== undefined ? { nextChargeAt: charge } : {}),
  }, now);
  await recordEvent(db, provider, ev, now);
  return repeat ? "duplicate" : "applied";
}

/**
 * Hourly (Worker cron): every PayMongo auto-renew the owner cancelled is stopped at PayMongo once its charge is less
 * than 36 hours away, even if PayMongo's renewal notice never came. One that fails is tried again next hour.
 */
export async function stopCancelledRenewals(env: Env, now = Date.now()): Promise<number> {
  let stopped = 0;
  for (const { sub, ownEndsAt } of await renewingSubscriptions(env.DB, "paymongo")) {
    if (!mustStopNow(sub, ownEndsAt, now)) continue;
    try { await cancelOther(env, sub, false, now); stopped++; }
    catch (e) { console.error("billing: couldn't stop a cancelled auto-renew", sub.providerRef, e instanceof Error ? e.message : e); }
  }
  return stopped;
}

/**
 * Reads a PayMongo subscription and applies what its notices would have: a paid latest invoice (same invoice id,
 * so it counts once), a failed renewal, unpaid (auto-renew over) or cancelled. Used by the "checking" page and the
 * hourly check, so a lost notice is caught. Returns PayMongo's reason when the last try failed (if `withError`).
 */
export async function syncPayMongo(env: Env, sub: Subscription, now: number, withError = true): Promise<string | null> {
  const pm = paymongoOf(env);
  if (!pm) return null;
  try {
    const s = await pm.subscription(sub.providerRef);
    const ref = sub.providerRef;
    if (s.invoice?.status === "paid") {
      await applyBillingEvent(env, "paymongo", { id: "sync_" + s.invoice.id, type: "payment.paid", subRef: ref, paymentId: s.invoice.id, amountPhp: s.invoice.amountPhp, paidAt: s.invoice.paidAt ?? now }, now);
      return null;
    }
    if (s.status === "incomplete_cancelled" || s.status === "cancelled") {
      await applyBillingEvent(env, "paymongo", { id: "sync_cancel_" + ref, type: "subscription.canceled", subRef: ref }, now);
      return null;
    }
    if (s.status === "unpaid") {
      await applyBillingEvent(env, "paymongo", { id: "sync_unpaid_" + ref, type: "subscription.ended", subRef: ref }, now);
      return null;
    }
    if (s.status === "past_due" && sub.status === "active") {
      await applyBillingEvent(env, "paymongo", { id: "sync_failed_" + (s.invoice?.id ?? ref), type: "payment.failed", subRef: ref }, now);
    }
    if (!withError || !s.paymentIntentId) return null;
    const pi = await pm.paymentIntent(s.paymentIntentId);
    return pi.status === "awaiting_payment_method" ? pi.error : null;
  } catch (e) {
    if (!(e instanceof PayMongoError)) throw e;
    console.error("billing: sync", e.message);
    return null;
  }
}

/**
 * Hourly (Worker cron): PayMongo checkouts still unpaid here after an hour are checked with PayMongo. One it dropped
 * (unpaid for 24 hours) is closed; one paid without its notice reaching us is applied.
 */
export async function recheckCheckouts(env: Env, now = Date.now()): Promise<number> {
  let checked = 0;
  for (const sub of await pendingCheckouts(env.DB, "paymongo")) {
    if (!recheckCheckout(sub, now)) continue;
    try { await syncPayMongo(env, sub, now, false); checked++; }
    catch (e) { console.error("billing: couldn't check a checkout", sub.providerRef, e instanceof Error ? e.message : e); }
  }
  return checked;
}

/**
 * Hourly (Worker cron): a PayMongo renewal that was due over an hour ago but isn't recorded is read from PayMongo,
 * so a lost or refused notice can't leave a paying shop dropping to Free.
 */
export async function recheckRenewals(env: Env, now = Date.now()): Promise<number> {
  let checked = 0;
  for (const { sub, ownEndsAt } of await renewingSubscriptions(env.DB, "paymongo")) {
    if (!recheckRenewal(sub, ownEndsAt, now)) continue;
    try { await syncPayMongo(env, sub, now, false); checked++; }
    catch (e) { console.error("billing: couldn't check a renewal", sub.providerRef, e instanceof Error ? e.message : e); }
  }
  return checked;
}
