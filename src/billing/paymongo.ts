// PayMongo (card and Maya auto-renew) through its Subscriptions API. Docs: https://docs.paymongo.com
// - Our prices are pesos; PayMongo wants centavos.
// - Card details never reach us: the owner's browser sends them straight to PayMongo with the public key
//   (src/pages/checkout-paymongo.html). Here we only use the secret key, server side.
// - PayMongo can't start a subscription later and cancels at once, so a plan change uses its change of plan
//   (next cycle) and "Cancel auto-renew" waits for the next invoice notice (src/billing/events.ts).
// - Its webhook is signed (Paymongo-Signature); events become our BillingEvent shape.

import type { BillingEvent } from "./rules.ts";
import type { PaidPlan } from "../plan-state.ts";

type Cycle = "month" | "year";
const BASE = "https://api.paymongo.com";

export class PayMongoError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, detail: string) { super(`PayMongo ${status} ${code}: ${detail}`); this.status = status; this.code = code; }
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** How old (or early) a signed request may be. PayMongo signs each delivery, retries included, with its own time. */
export const SIGNATURE_MAX_AGE_MS = 10 * 60_000;

/**
 * Checks PayMongo's signature header `t=<time>,te=<test sig>,li=<live sig>`: HMAC-SHA256 of `t.rawBody`, and that
 * `t` is recent, so a copied request can't be replayed later.
 */
export async function verifySignature(header: string | null, raw: string, secret: string, live: boolean, now = Date.now()): Promise<boolean> {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(",").map((kv) => { const i = kv.indexOf("="); return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()]; }));
  const t = parts.t, sig = live ? parts.li : parts.te;
  if (!t || !sig || !/^\d+$/.test(t) || Math.abs(now - Number(t) * 1000) > SIGNATURE_MAX_AGE_MS) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(t + "." + raw)));
  const want = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (want.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}

/**
 * A PayMongo webhook body as our event, or null for events we don't act on (or can't read).
 * Invoice events name their subscription in `resource_id`; subscription events are the subscription itself.
 * An invoice is paid once, so its id is the payment's reference.
 */
export function toBillingEvent(payload: unknown): BillingEvent | null {
  const d = obj(obj(payload).data), a = obj(d.attributes), res = obj(a.data), ra = obj(res.attributes);
  const id = str(d.id), type = str(a.type);
  if (!id || !type) return null;
  if (type.startsWith("subscription.invoice.")) {
    const subRef = str(ra.resource_id) ?? str(obj(ra.subscription).id);
    if (!subRef) return null;
    if (type === "subscription.invoice.paid") {
      const paymentId = str(res.id), amount = ra.amount;
      if (!paymentId || typeof amount !== "number") return null;
      const at = typeof a.created_at === "number" ? a.created_at * 1000 : Date.now();
      return { id, type: "payment.paid", subRef, paymentId, amountPhp: Math.round(amount) / 100, paidAt: at };
    }
    if (type === "subscription.invoice.payment_failed") return { id, type: "payment.failed", subRef };
    if (type === "subscription.invoice.created" || type === "subscription.invoice.finalized") {
      const invoiceId = str(res.id);
      return invoiceId ? { id, type: "renewal.upcoming", subRef, invoiceId } : { id, type: "renewal.upcoming", subRef };
    }
    return null;
  }
  const subRef = str(res.id);
  if (!subRef) return null;
  if (type === "subscription.past_due") return { id, type: "payment.failed", subRef };
  if (type === "subscription.unpaid") return { id, type: "subscription.ended", subRef };
  if (type === "subscription.updated" && (ra.status === "cancelled" || ra.status === "incomplete_cancelled")) return { id, type: "subscription.canceled", subRef };
  return null;
}

/** Whether PayMongo still waits for this subscription's first payment (it drops unpaid ones after 24 hours). */
export const stillPayable = (status: string): boolean => status === "incomplete";

/** PayMongo needs a first and last name for a customer. Only the shop owner's, never queue customers'. */
export function splitName(name: string, email: string): { first: string; last: string } {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = (words[0] ?? email.split("@")[0] ?? "Owner").slice(0, 100);
  const last = (words.slice(1).join(" ") || first).slice(0, 100);
  return { first, last };
}

const LABEL: Record<PaidPlan, string> = { pro: "Pro", max: "Max" };
const INTERVAL: Record<Cycle, string> = { month: "monthly", year: "yearly" };

/** How long one PayMongo call may take. Without a limit, a PayMongo that accepts the connection and never answers
 * would hold the hourly check (and the page waiting on it) forever. */
export const PAYMONGO_TIMEOUT_MS = 15_000;

/** PayMongo's REST API with the secret key. `base`, `f` and `timeoutMs` are swapped in tests. */
export function paymongoClient(secretKey: string, base = BASE, f: typeof fetch = fetch, timeoutMs = PAYMONGO_TIMEOUT_MS) {
  async function call(method: string, path: string, attributes?: Record<string, unknown>): Promise<unknown> {
    let r: Response;
    try {
      r = await f(base + path, {
        method,
        headers: { Authorization: "Basic " + btoa(secretKey + ":"), Accept: "application/json", ...(attributes ? { "Content-Type": "application/json" } : {}) },
        ...(attributes ? { body: JSON.stringify({ data: { attributes } }) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      // No reply at all (network down, DNS, connection reset, no answer in time): the same "couldn't reach PayMongo" as an error reply.
      throw new PayMongoError(503, "unreachable", e instanceof Error ? e.message : String(e));
    }
    const body: unknown = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = obj((obj(body).errors as unknown[] | undefined)?.[0]);
      throw new PayMongoError(r.status, str(e.code) ?? "error", str(e.detail) ?? r.statusText);
    }
    return obj(body).data;
  }
  const idOf = (data: unknown): string => {
    const id = str(obj(data).id);
    if (!id) throw new PayMongoError(502, "no_id", "reply without an id");
    return id;
  };

  return {
    async createPlan(plan: PaidPlan, cycle: Cycle, amountPhp: number): Promise<string> {
      return idOf(await call("POST", "/v1/subscriptions/plans", {
        amount: Math.round(amountPhp * 100), currency: "PHP", interval: INTERVAL[cycle], interval_count: 1,
        name: `Aqona ${LABEL[plan]} (${INTERVAL[cycle]})`, description: `Aqona ${LABEL[plan]}, billed ${INTERVAL[cycle]}`,
      }));
    },
    /** A customer for this email: a new one, or the one PayMongo already has (emails are unique there). */
    async customer(c: { first: string; last: string; email: string }): Promise<string> {
      try {
        return idOf(await call("POST", "/v1/customers", { first_name: c.first, last_name: c.last, email: c.email, default_device: "email" }));
      } catch (e) {
        if (!(e instanceof PayMongoError) || e.status >= 500) throw e;
        const found = await call("GET", "/v1/customers?email=" + encodeURIComponent(c.email));
        const first = Array.isArray(found) ? found[0] : undefined;
        if (!first) throw e;
        return idOf(first);
      }
    },
    async createSubscription(customerId: string, planId: string): Promise<{ id: string }> {
      return { id: idOf(await call("POST", "/v1/subscriptions", { customer_id: customerId, plan_id: planId })) };
    },
    async subscription(id: string): Promise<{ status: string; invoice: { id: string; status: string; amountPhp: number; paidAt: number | null } | null; paymentIntentId: string | null }> {
      const a = obj(obj(await call("GET", "/v1/subscriptions/" + encodeURIComponent(id))).attributes);
      const inv = obj(a.latest_invoice);
      const invId = str(inv.id);
      return {
        status: str(a.status) ?? "",
        invoice: invId ? {
          id: invId, status: str(inv.status) ?? "", amountPhp: typeof inv.amount === "number" ? Math.round(inv.amount) / 100 : 0,
          // An invoice has no paid time of its own; its last update is when it was paid.
          paidAt: str(inv.status) === "paid" && typeof inv.updated_at === "number" ? inv.updated_at * 1000 : null,
        } : null,
        paymentIntentId: str(obj(inv.payment_intent).id),
      };
    },
    async paymentIntent(id: string): Promise<{ clientKey: string | null; status: string; error: string | null }> {
      const a = obj(obj(await call("GET", "/v1/payment_intents/" + encodeURIComponent(id))).attributes);
      const err = obj(a.last_payment_error);
      return { clientKey: str(a.client_key), status: str(a.status) ?? "", error: str(err.failed_message) ?? str(err.message) ?? null };
    },
    /** Takes effect at the next billing cycle (PayMongo's rule). */
    async changePlan(id: string, planId: string): Promise<void> {
      await call("PUT", "/v1/subscriptions/" + encodeURIComponent(id) + "/plan", { plan_id: planId });
    },
    /** Cancels at once. Safe to repeat: a subscription that's gone or already cancelled counts as done. */
    async cancel(id: string): Promise<void> {
      try {
        await call("POST", "/v1/subscriptions/" + encodeURIComponent(id) + "/cancel", { cancellation_reason: "other" });
      } catch (e) {
        if (!(e instanceof PayMongoError)) throw e;
        if (e.status === 404) return;
        let status = "";
        try { status = (await this.subscription(id)).status; } catch (g) { if (g instanceof PayMongoError && g.status === 404) return; throw e; }
        if (status !== "cancelled" && status !== "incomplete_cancelled") throw e;
      }
    },
  };
}
export type PayMongoClient = ReturnType<typeof paymongoClient>;
