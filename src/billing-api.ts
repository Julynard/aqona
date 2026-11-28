// The owner's billing: see the plan and payments, start a checkout, cancel or turn auto-renew back on
// (/api/app/billing*), and the pages around checkout (/app/billing/checkout/<id> for test payments,
// /app/billing/done to wait for the payment). Only the shop's owner (or Aqona's own people) may use any of it.
// Nothing here grants paid time by itself: periods come only from payment events (src/billing/events.ts).

import CHECKOUT_SIM_HTML from "./pages/checkout-sim.html";
import BILLING_DONE_HTML from "./pages/billing-done.html";
import type { SessionInfo } from "./auth.ts";
import { allows, isSuperadmin } from "./access.ts";
import { roleIn } from "./queues.ts";
import { PRICES } from "./plans.ts";
import { planState } from "./plan-state.ts";
import { periodsOf, shopAccess } from "./periods.ts";
import { planBanner, planChip } from "./over-limit.ts";
import { billingProvider, changeKind, currentSubscription, renewalOf, scheduledSubscription } from "./billing/rules.ts";
import type { Provider, Subscription } from "./billing/rules.ts";
import { insertSubscription, subscriptionById, subscriptionsOf, setSubscription } from "./billing/store.ts";
import { applyBillingEvent, providerApi } from "./billing/events.ts";
import { simulated } from "./billing/simulated.ts";
import { fill, safeJson } from "./html.ts";

const json = (obj: unknown, status = 200): Response => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const page = (body: string, status = 200): Response => new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
const message = (text: string, status: number): Response =>
  page(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Billing · Aqona</title><p style="font:16px system-ui;margin:24px">${text} <a href="/app">Back to your shop</a></p>`, status);
const NOT_OWNER = "Only the owner can manage billing.";

/** Which provider this person may pay with right now (null = paid plans are "coming soon" for them). */
export function providerFor(env: Env, request: Request, email: string): Provider | null {
  void request;
  return billingProvider(env.PAYMENT_PROVIDER, env.PAYMENT_TEST_EVERYONE, isSuperadmin(email, env.SUPERADMIN_EMAILS));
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
  return {
    provider: providerFor(env, request, session.user.email), state, current, scheduled: scheduledSubscription(subs, now), subscriptions: subs,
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
    const sub = await subscriptionById(env.DB, url.searchParams.get("sub") ?? "");
    if (!sub || !(await isOwner(env, session, sub.workspaceId))) return json({ error: NOT_OWNER }, 403);
    return json({ status: sub.status, plan: sub.plan, cycle: sub.cycle, startsAt: sub.startsAt });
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
    const kind = changeKind(state, currentSubscription(subs, now), plan, cycle);
    if (kind === "same") return json({ error: "You're already on this plan." }, 409);
    if (kind === "resume") return json({ error: "Turn auto-renew back on instead." }, 409);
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
    const subs = await subscriptionsOf(env.DB, workspaceId);
    const current = currentSubscription(subs, now);
    if (!current || current.status !== "active" || current.cancelAtPeriodEnd === cancel) {
      return json({ error: cancel ? "There's no auto-renew to cancel." : "Auto-renew is already on." }, 409);
    }
    // Tell the provider first; a subscription this build can't reach is never changed only in our database.
    const api = providerApi(current.provider);
    if (!api) return json({ error: "This subscription can't be changed here yet. Message Aqona." }, 409);
    if (cancel) await api.cancel(current.providerRef, true); else await api.resume(current.providerRef);
    await setSubscription(env.DB, current.id, { cancelAtPeriodEnd: cancel }, now);
    // Keeping the current plan after all: a change scheduled for the end of the paid time is called off.
    if (!cancel) {
      for (const s of subs.filter((x) => x.status === "active" && x.startsAt > now)) {
        const other = providerApi(s.provider);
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

/** /app/billing/checkout/<id> (test checkout) and /app/billing/done?sub=<id>. Signed-in owners only. */
export async function billingPage(request: Request, env: Env, session: SessionInfo): Promise<Response> {
  const url = new URL(request.url);
  const m = url.pathname.match(/^\/app\/billing\/checkout\/([0-9a-f-]{36})$/);
  const id = m ? m[1]! : url.pathname === "/app/billing/done" ? url.searchParams.get("sub") ?? "" : "";
  if (!id) return message("This page doesn't exist.", 404);
  const sub = await subscriptionById(env.DB, id);
  if (!sub || !(await isOwner(env, session, sub.workspaceId))) return message(NOT_OWNER, 403);
  if (m) {
    if (sub.provider !== "simulated" || providerFor(env, request, session.user.email) !== "simulated") return message("Test payments are off.", 409);
    if (sub.status !== "pending") return message("This checkout is already finished.", 409);
    const shop = await env.DB.prepare('select name from "organization" where id = ?').bind(sub.workspaceId).first<{ name: string }>();
    return page(fill(CHECKOUT_SIM_HTML, { SUB: safeJson({ id: sub.id, plan: sub.plan, cycle: sub.cycle, startsAt: sub.startsAt, amount: PRICES[sub.plan][sub.cycle], shop: shop?.name ?? "" }) }));
  }
  return page(fill(BILLING_DONE_HTML, { SUB: safeJson({ id: sub.id, workspaceId: sub.workspaceId }) }));
}
