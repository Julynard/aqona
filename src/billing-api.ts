// The owner's billing: see the plan and payments, start a checkout, cancel or turn auto-renew back on
// (/api/app/billing*), and the pages around checkout (/app/billing/checkout/<id> for test payments,
// /app/billing/done to wait for the payment). Only the shop's owner (or Aqona's own people) may use any of it.
// Nothing here grants paid time by itself: periods come only from payment events (src/billing/events.ts).

import CHECKOUT_SIM_HTML from "./pages/checkout-sim.html";
import CHECKOUT_PM_HTML from "./pages/checkout-paymongo.html";
import BILLING_DONE_HTML from "./pages/billing-done.html";
import type { SessionInfo } from "./auth.ts";
import { allows, isSuperadmin } from "./access.ts";
import { roleIn } from "./queues.ts";
import { PRICES } from "./plans.ts";
import { planState } from "./plan-state.ts";
import { periodsOf, shopAccess } from "./periods.ts";
import { planBanner, planChip, shortDate } from "./over-limit.ts";
import { billingProvider, cancelNow, changeKind, currentSubscription, payOpenInvoice, periodForPayment, renewalOf, scheduledSubscription } from "./billing/rules.ts";
import type { Provider, Subscription } from "./billing/rules.ts";
import { insertSubscription, subscriptionById, subscriptionsOf, setSubscription } from "./billing/store.ts";
import { applyBillingEvent } from "./billing/events.ts";
import { paymongoCustomerId, paymongoLive, paymongoOf, paymongoPlanId, providerApi } from "./billing/providers.ts";
import { PayMongoError, stillPayable, toBillingEvent, verifySignature } from "./billing/paymongo.ts";
import { simulated } from "./billing/simulated.ts";
import { fill, safeJson } from "./html.ts";

const json = (obj: unknown, status = 200): Response => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const page = (body: string, status = 200): Response => new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
const message = (text: string, status: number): Response =>
  page(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Billing · Aqona</title><p style="font:16px system-ui;margin:24px">${text} <a href="/app">Back to your shop</a></p>`, status);
const NOT_OWNER = "Only the owner can manage billing.";
const PM_DOWN = "We couldn't reach PayMongo. Try again in a minute.";
const NAME = { pro: "Pro", max: "Max" } as const;
const CYCLE = { month: "monthly", year: "yearly" } as const;
const peso = (n: number): string => "₱" + n.toLocaleString("en-US");
/** A PayMongo checkout not paid yet can be reused for this long (PayMongo drops it after 24 hours). */
const REUSE_MS = 20 * 3_600_000;

/** Which provider this person may pay with right now (null = paid plans are "coming soon" for them). */
export function providerFor(env: Env, request: Request, email: string): Provider | null {
  void request;
  return billingProvider(env.PAYMENT_PROVIDER, env.PAYMENT_TEST_EVERYONE, isSuperadmin(email, env.SUPERADMIN_EMAILS), env.PAYMONGO_SECRET_KEY);
}

async function isOwner(env: Env, session: SessionInfo, workspaceId: string): Promise<boolean> {
  return !!workspaceId && allows("owner", await roleIn(env, session.user, workspaceId));
}

/** Everything the Billing tab shows for one shop. */
async function billingView(env: Env, request: Request, session: SessionInfo, workspaceId: string, now = Date.now()) {
  const [periods, subs, access] = await Promise.all([periodsOf(env.DB, workspaceId), subscriptionsOf(env.DB, workspaceId), shopAccess(env.DB, workspaceId, now)]);
  const state = planState(periods, now);
  const current = currentSubscription(subs, now);
  const renew = renewalOf(current);
  // A PayMongo plan change waits on the subscription paying now and starts at its next renewal.
  const coming = current?.next && !current.cancelAtPeriodEnd && state.endsAt !== null ? { ...current, ...current.next, startsAt: state.endsAt } : null;
  return {
    provider: providerFor(env, request, session.user.email), state, current, scheduled: scheduledSubscription(subs, now) ?? coming, subscriptions: subs,
    payments: periods.filter((p) => p.voidedAt === null), prices: PRICES,
    chip: planChip(state, renew), banner: planBanner(state, access.paused.size, renew),
  };
}

export async function handleBillingApi(request: Request, env: Env, session: SessionInfo): Promise<Response> {
  const url = new URL(request.url);
  const p = url.pathname;
  const now = Date.now();

  if (p === "/api/app/billing" && request.method === "GET") {
    const workspaceId = url.searchParams.get("workspaceId") ?? "";
    if (!(await isOwner(env, session, workspaceId))) return json({ error: NOT_OWNER }, 403);
    return json(await billingView(env, request, session, workspaceId, now));
  }

  if (p === "/api/app/billing/status" && request.method === "GET") {
    let sub = await subscriptionById(env.DB, url.searchParams.get("sub") ?? "");
    if (!sub || !(await isOwner(env, session, sub.workspaceId))) return json({ error: NOT_OWNER }, 403);
    // Ask PayMongo directly too, so the page doesn't depend on the webhook arriving first.
    const payError = sub.provider === "paymongo" && (sub.status === "pending" || sub.status === "past_due") ? await syncPayMongo(env, sub, now) : null;
    sub = (await subscriptionById(env.DB, sub.id)) ?? sub;
    return json({ status: sub.status, plan: sub.plan, cycle: sub.cycle, startsAt: sub.startsAt, payError });
  }

  if (request.method !== "POST") return json({ error: "not found" }, 404);
  let body: Record<string, unknown> = {};
  try { const v: unknown = JSON.parse((await request.text()).slice(0, 10_000) || "{}"); if (v && typeof v === "object" && !Array.isArray(v)) body = v as Record<string, unknown>; else throw 0; }
  catch { return json({ error: "bad request" }, 400); }
  const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId : "";
  const provider = providerFor(env, request, session.user.email);

  if (p === "/api/app/billing/checkout") {
    if (!(await isOwner(env, session, workspaceId))) return json({ error: NOT_OWNER }, 403);
    const plan = body.plan, cycle = body.cycle;
    if ((plan !== "pro" && plan !== "max") || (cycle !== "month" && cycle !== "year")) return json({ error: "Pick Pro or Max, monthly or yearly." }, 400);
    if (!provider) return json({ error: "Paid plans are coming soon." }, 409);
    const [periods, subs] = await Promise.all([periodsOf(env.DB, workspaceId), subscriptionsOf(env.DB, workspaceId)]);
    const state = planState(periods, now);
    const current = currentSubscription(subs, now);
    // A PayMongo renewal that failed: "Pay now" pays that open renewal (a second subscription could charge twice).
    if (provider === "paymongo" && payOpenInvoice(current, plan, cycle)) return json({ url: "/app/billing/pay/" + current!.id, kind: "new" });
    const kind = changeKind(state, current, plan, cycle);
    if (kind === "same") return json({ error: "You're already on this plan." }, 409);
    if (kind === "resume") return json({ error: "Turn auto-renew back on instead." }, 409);
    if (provider === "paymongo") {
      try { return await paymongoCheckout(env, session, workspaceId, subs, state.endsAt, kind, plan, cycle, body.confirm === true, now); }
      catch (e) { if (!(e instanceof PayMongoError)) throw e; console.error("billing: checkout", e.message); return json({ error: PM_DOWN }, 502); }
    }
    // A lower plan or another cycle starts when the paid time ends; anything else starts now.
    const startsAt = kind === "schedule" && state.endsAt !== null ? state.endsAt : now;
    const sub: Omit<Subscription, "createdAt"> = {
      id: crypto.randomUUID(), workspaceId, provider, providerRef: simulated.newRef(), plan, cycle, status: "pending", cancelAtPeriodEnd: false, startsAt,
    };
    await insertSubscription(env.DB, sub, session.user.email, now);
    return json({ url: simulated.checkoutUrl(sub.id), kind });
  }

  if (p === "/api/app/billing/cancel" || p === "/api/app/billing/resume") {
    if (!(await isOwner(env, session, workspaceId))) return json({ error: NOT_OWNER }, 403);
    const cancel = p.endsWith("/cancel");
    const [subs, periods] = await Promise.all([subscriptionsOf(env.DB, workspaceId), periodsOf(env.DB, workspaceId)]);
    const current = currentSubscription(subs, now);
    const comingChange = !!current?.next && !current.cancelAtPeriodEnd;
    if (!current || current.status !== "active" || (cancel ? current.cancelAtPeriodEnd : !current.cancelAtPeriodEnd && !comingChange)) {
      return json({ error: cancel ? "There's no auto-renew to cancel." : "Auto-renew is already on." }, 409);
    }
    // Tell the provider first; a subscription this build can't reach is never changed only in our database.
    const api = providerApi(env, current.provider);
    if (!api) return json({ error: "This subscription can't be changed here yet. Message Aqona." }, 409);
    try {
      if (cancel && cancelNow(current.provider, planState(periods, now).endsAt, now, current.renewalNoticeAt ?? null)) {
        // PayMongo already announced the next charge, or it's too close to wait for the notice: stop it now
        // (the paid time stays).
        await api.cancel(current.providerRef, false);
        await setSubscription(env.DB, current.id, { status: "canceled", cancelAtPeriodEnd: false, next: null }, now);
        return json({ ok: true });
      }
      if (cancel && current.next) {
        // A plan change was coming: PayMongo goes back to the current plan, so turning auto-renew back on later
        // means the plan the owner has now, not a change they may have forgotten.
        const pm = paymongoOf(env);
        if (!pm) return json({ error: "This subscription can't be changed here yet. Message Aqona." }, 409);
        await pm.changePlan(current.providerRef, await paymongoPlanId(env, pm, current.plan, current.cycle));
        await setSubscription(env.DB, current.id, { next: null }, now);
      }
      if (!cancel && comingChange) {
        // "Keep <plan> instead": PayMongo goes back to the current plan at the next renewal.
        const pm = paymongoOf(env);
        if (!pm) return json({ error: "This subscription can't be changed here yet. Message Aqona." }, 409);
        await pm.changePlan(current.providerRef, await paymongoPlanId(env, pm, current.plan, current.cycle));
        await setSubscription(env.DB, current.id, { next: null }, now);
        return json({ ok: true });
      }
      if (cancel) await api.cancel(current.providerRef, true); else await api.resume(current.providerRef);
    } catch (e) { if (!(e instanceof PayMongoError)) throw e; console.error("billing: renew", e.message); return json({ error: PM_DOWN }, 502); }
    await setSubscription(env.DB, current.id, { cancelAtPeriodEnd: cancel }, now);
    // Keeping the current plan after all: a change scheduled for the end of the paid time is called off.
    if (!cancel) {
      for (const s of subs.filter((x) => x.status === "active" && x.startsAt > now)) {
        const other = providerApi(env, s.provider);
        if (!other) continue;
        await other.cancel(s.providerRef, false);
        await setSubscription(env.DB, s.id, { status: "canceled", cancelAtPeriodEnd: false }, now);
      }
    }
    return json({ ok: true });
  }

  // The test checkout's three buttons. Only for test subscriptions still waiting for payment.
  if (p === "/api/app/billing/simulate") {
    const sub = await subscriptionById(env.DB, typeof body.subscriptionId === "string" ? body.subscriptionId : "");
    if (!sub || !(await isOwner(env, session, sub.workspaceId))) return json({ error: NOT_OWNER }, 403);
    if (sub.provider !== "simulated" || provider !== "simulated") return json({ error: "Test payments are off." }, 409);
    if (sub.status !== "pending") return json({ error: "This checkout is already finished." }, 409);
    if (body.outcome === "paid") {
      // Fixed ids for this checkout's own payment: paying it twice at once counts once.
      await applyBillingEvent(env, "simulated", sub.startsAt > now + 60_000 ? simulated.event("subscription.activated", sub, "first_" + sub.id) : simulated.paidEvent(sub, now, "first_" + sub.id), now);
      return json({ ok: true, next: "/app/billing/done?sub=" + sub.id });
    }
    if (body.outcome === "declined") {
      await applyBillingEvent(env, "simulated", simulated.event("payment.failed", sub), now);
      return json({ ok: false, error: "Card declined (test). Try again or cancel." });
    }
    if (body.outcome === "cancel") {
      await applyBillingEvent(env, "simulated", simulated.event("subscription.canceled", sub), now);
      return json({ ok: true, next: "/app?shop=" + encodeURIComponent(sub.workspaceId) + "#billing" });
    }
    return json({ error: "bad request" }, 400);
  }

  return json({ error: "not found" }, 404);
}

/**
 * A PayMongo checkout. A plan change on the PayMongo subscription paying now needs no payment: PayMongo switches
 * at the next renewal (after the owner confirms). Anything else is a new subscription, paid now on our card/Maya
 * page; if the shop still has paid time, the new period starts when it ends.
 */
async function paymongoCheckout(env: Env, session: SessionInfo, workspaceId: string, subs: Subscription[], endsAt: number | null,
  kind: string, plan: "pro" | "max", cycle: "month" | "year", confirmed: boolean, now: number): Promise<Response> {
  const pm = paymongoOf(env)!;
  const current = currentSubscription(subs, now);
  if (kind === "schedule" && current?.provider === "paymongo" && current.status === "active" && endsAt !== null) {
    if (!current.cancelAtPeriodEnd && current.next?.plan === plan && current.next.cycle === cycle) return json({ error: "This change is already set." }, 409);
    if (!confirmed) return json({ confirm: `Change to ${NAME[plan]} (${CYCLE[cycle]}) on ${shortDate(endsAt)}? From then you pay ${peso(PRICES[plan][cycle])} a ${cycle}. Nothing is charged today.` });
    await pm.changePlan(current.providerRef, await paymongoPlanId(env, pm, plan, cycle));
    await setSubscription(env.DB, current.id, { next: { plan, cycle }, cancelAtPeriodEnd: false }, now);
    return json({ ok: true, kind });
  }
  // A failed PayMongo renewal on another plan: stop it first, so its retries can't charge alongside the new one.
  if (current?.provider === "paymongo" && current.status === "past_due") {
    await pm.cancel(current.providerRef);
    await setSubscription(env.DB, current.id, { status: "canceled", cancelAtPeriodEnd: false }, now);
  }
  // The same checkout started a moment ago and not paid yet: use it again instead of a new one at PayMongo, if
  // PayMongo still waits on it. One PayMongo dropped (or that was paid meanwhile) is brought up to date instead.
  const again = subs.find((s) => s.provider === "paymongo" && s.status === "pending" && s.plan === plan && s.cycle === cycle && s.createdAt > now - REUSE_MS);
  if (again) {
    if (stillPayable((await pm.subscription(again.providerRef)).status)) return json({ url: "/app/billing/pay/" + again.id, kind });
    await syncPayMongo(env, again, now);
    const after = (await subscriptionById(env.DB, again.id))?.status;
    if (after === "active") return json({ url: "/app/billing/done?sub=" + again.id, kind });
    if (after === "pending") await setSubscription(env.DB, again.id, { status: "canceled" }, now);
  }
  const ref = (await pm.createSubscription(await paymongoCustomerId(env, pm, session.user), await paymongoPlanId(env, pm, plan, cycle))).id;
  const id = crypto.randomUUID();
  await insertSubscription(env.DB, { id, workspaceId, provider: "paymongo", providerRef: ref, plan, cycle, status: "pending", cancelAtPeriodEnd: false, startsAt: now }, session.user.email, now);
  return json({ url: "/app/billing/pay/" + id, kind });
}

/**
 * Reads a PayMongo subscription still waiting for its first payment. A paid first invoice is applied like the
 * webhook would (same invoice id, so it counts once); a dropped checkout is marked cancelled. Returns PayMongo's
 * reason when the last try failed.
 */
async function syncPayMongo(env: Env, sub: Subscription, now: number): Promise<string | null> {
  const pm = paymongoOf(env);
  if (!pm) return null;
  try {
    const s = await pm.subscription(sub.providerRef);
    if (s.invoice?.status === "paid") {
      await applyBillingEvent(env, "paymongo", { id: "sync_" + s.invoice.id, type: "payment.paid", subRef: sub.providerRef, paymentId: s.invoice.id, amountPhp: s.invoice.amountPhp, paidAt: now }, now);
      return null;
    }
    if (s.status === "incomplete_cancelled" || s.status === "cancelled") {
      await applyBillingEvent(env, "paymongo", { id: "sync_cancel_" + sub.providerRef, type: "subscription.canceled", subRef: sub.providerRef }, now);
      return null;
    }
    if (!s.paymentIntentId) return null;
    const pi = await pm.paymentIntent(s.paymentIntentId);
    return pi.status === "awaiting_payment_method" ? pi.error : null;
  } catch (e) {
    if (!(e instanceof PayMongoError)) throw e;
    console.error("billing: sync", e.message);
    return null;
  }
}

/** PayMongo's webhook. Nothing is read before the signature checks out; PayMongo retries anything but 2xx. */
export async function paymongoWebhook(request: Request, env: Env): Promise<Response> {
  const raw = (await request.text()).slice(0, 256_000);
  if (!(await verifySignature(request.headers.get("paymongo-signature"), raw, env.PAYMONGO_WEBHOOK_SECRET ?? "", paymongoLive(env)))) {
    console.log("billing: paymongo webhook refused (bad or old signature)");
    return json({ error: "bad signature" }, 401);
  }
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return json({ error: "bad request" }, 400); }
  // A live notice on a test site (or the other way round) is never acted on.
  const livemode = (payload as { data?: { attributes?: { livemode?: unknown } } } | null)?.data?.attributes?.livemode;
  const ev = livemode === undefined || livemode === paymongoLive(env) ? toBillingEvent(payload) : null;
  if (!ev) {
    // Type and id only: PayMongo's bodies can hold the owner's name and email.
    const d = (payload && typeof payload === "object" ? (payload as { data?: { id?: unknown; attributes?: { type?: unknown } } }).data : undefined);
    console.log("billing: paymongo event not used", String(d?.attributes?.type ?? "?"), String(d?.id ?? "?"));
    return json({ ok: true, used: false });
  }
  try { return json({ ok: true, result: await applyBillingEvent(env, "paymongo", ev) }); }
  catch (e) { console.error("billing: paymongo event failed", ev.type, ev.id, e instanceof Error ? e.message : e); return json({ error: "try again" }, 500); }
}

/** /app/billing/checkout/<id> (test checkout), /app/billing/pay/<id> (PayMongo) and /app/billing/done?sub=<id>. Signed-in owners only. */
export async function billingPage(request: Request, env: Env, session: SessionInfo): Promise<Response> {
  const url = new URL(request.url);
  const m = url.pathname.match(/^\/app\/billing\/checkout\/([0-9a-f-]{36})$/);
  const pay = url.pathname.match(/^\/app\/billing\/pay\/([0-9a-f-]{36})$/);
  const id = m ? m[1]! : pay ? pay[1]! : url.pathname === "/app/billing/done" ? url.searchParams.get("sub") ?? "" : "";
  if (!id) return message("This page doesn't exist.", 404);
  const sub = await subscriptionById(env.DB, id);
  if (!sub || !(await isOwner(env, session, sub.workspaceId))) return message(NOT_OWNER, 403);
  if (pay) return paymongoPage(env, request, session, sub);
  if (m) {
    if (sub.provider !== "simulated" || providerFor(env, request, session.user.email) !== "simulated") return message("Test payments are off.", 409);
    if (sub.status !== "pending") return message("This checkout is already finished.", 409);
    const shop = await env.DB.prepare('select name from "organization" where id = ?').bind(sub.workspaceId).first<{ name: string }>();
    return page(fill(CHECKOUT_SIM_HTML, { SUB: safeJson({ id: sub.id, plan: sub.plan, cycle: sub.cycle, startsAt: sub.startsAt, amount: PRICES[sub.plan][sub.cycle], shop: shop?.name ?? "" }) }));
  }
  return page(fill(BILLING_DONE_HTML, { SUB: safeJson({ id: sub.id, workspaceId: sub.workspaceId, retry: sub.provider === "paymongo" ? "/app/billing/pay/" + sub.id : null }) }));
}

/** Our card/Maya page for a PayMongo checkout. The browser sends card details to PayMongo, never to us. */
async function paymongoPage(env: Env, request: Request, session: SessionInfo, sub: Subscription): Promise<Response> {
  const done = "/app/billing/done?sub=" + sub.id;
  if (sub.provider !== "paymongo" || providerFor(env, request, session.user.email) !== "paymongo") return message("Card payments are off.", 409);
  // A first payment, or a failed renewal being paid by hand ("Pay now"): both pay the subscription's latest invoice.
  if (sub.status !== "pending" && sub.status !== "past_due") return Response.redirect(new URL(done, request.url).toString(), 303);
  const pm = paymongoOf(env);
  if (!pm || !env.PAYMONGO_PUBLIC_KEY) return message("Card payments aren't set up yet.", 409);
  let info;
  try {
    const s = await pm.subscription(sub.providerRef);
    if (s.invoice?.status === "paid" || !s.paymentIntentId) return Response.redirect(new URL(done, request.url).toString(), 303);
    info = { piId: s.paymentIntentId, clientKey: (await pm.paymentIntent(s.paymentIntentId)).clientKey };
  } catch (e) { if (!(e instanceof PayMongoError)) throw e; console.error("billing: pay page", e.message); return message(PM_DOWN, 502); }
  if (!info.clientKey) return message(PM_DOWN, 502);
  const [shop, periods] = await Promise.all([
    env.DB.prepare('select name from "organization" where id = ?').bind(sub.workspaceId).first<{ name: string }>(),
    periodsOf(env.DB, sub.workspaceId),
  ]);
  const origin = (env.PUBLIC_URL || new URL(request.url).origin).replace(/\/$/, "");
  return page(fill(CHECKOUT_PM_HTML, { SUB: safeJson({
    id: sub.id, workspaceId: sub.workspaceId, plan: sub.plan, cycle: sub.cycle, amount: PRICES[sub.plan][sub.cycle], shop: shop?.name ?? "",
    startsAt: periodForPayment(periods, sub, Date.now()).startsAt, test: !paymongoLive(env), publicKey: env.PAYMONGO_PUBLIC_KEY,
    paymentIntent: info.piId, clientKey: info.clientKey, returnUrl: origin + "/app/billing/done?sub=" + sub.id, email: session.user.email,
  }) }));
}
