import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifySignature, toBillingEvent, splitName, paymongoClient, stillPayable, PayMongoError } from "../src/billing/paymongo.ts";

const SECRET = "whsk_test_secret";
const sign = (raw: string, t = "1700000000", secret = SECRET): string => createHmac("sha256", secret).update(t + "." + raw).digest("hex");

const T = 1_700_000_000_000; // the time in the test headers below, in ms
test("webhook signature: test mode checks te, live mode checks li, anything else fails", async () => {
  const raw = '{"data":{"id":"evt_1"}}';
  const good = sign(raw);
  assert.equal(await verifySignature(`t=1700000000,te=${good},li=`, raw, SECRET, false, T), true);
  assert.equal(await verifySignature(`t=1700000000,te=${good},li=`, raw, SECRET, true, T), false);
  assert.equal(await verifySignature(`t=1700000000,te=,li=${good}`, raw, SECRET, true, T), true);
  assert.equal(await verifySignature(`t=1700000000,te=${good},li=`, raw + " ", SECRET, false, T), false);
  assert.equal(await verifySignature(`t=1700000001,te=${good},li=`, raw, SECRET, false, T), false);
  assert.equal(await verifySignature(`t=1700000000,te=${sign(raw, "1700000000", "whsk_other")},li=`, raw, SECRET, false, T), false);
  assert.equal(await verifySignature(null, raw, SECRET, false, T), false);
  assert.equal(await verifySignature("garbage", raw, SECRET, false, T), false);
  assert.equal(await verifySignature(`t=1700000000,te=${good}`, raw, "", false, T), false);
});

test("webhook signature: only fresh requests count (a copied old one can't be replayed)", async () => {
  const raw = '{"data":{"id":"evt_1"}}', h = `t=1700000000,te=${sign(raw)},li=`;
  assert.equal(await verifySignature(h, raw, SECRET, false, T + 9 * 60_000), true);
  assert.equal(await verifySignature(h, raw, SECRET, false, T + 11 * 60_000), false);
  assert.equal(await verifySignature(h, raw, SECRET, false, T - 11 * 60_000), false);
});

const evt = (type: string, data: unknown, created_at = 1_700_000_000) => ({ data: { id: "evt_9", type: "event", attributes: { type, livemode: false, created_at, data } } });
const invoice = (status = "paid") => ({ id: "inv_5", type: "invoice", attributes: { amount: 29900, currency: "PHP", resource_id: "subs_7", status } });
const subscription = (status: string) => ({ id: "subs_7", type: "subscription", attributes: { status, plan_id: "plan_1" } });

test("PayMongo events become our events", () => {
  assert.deepEqual(toBillingEvent(evt("subscription.invoice.paid", invoice())), { id: "evt_9", type: "payment.paid", subRef: "subs_7", paymentId: "inv_5", amountPhp: 299, paidAt: 1_700_000_000_000 });
  assert.deepEqual(toBillingEvent(evt("subscription.invoice.payment_failed", invoice("open"))), { id: "evt_9", type: "payment.failed", subRef: "subs_7" });
  assert.deepEqual(toBillingEvent(evt("subscription.past_due", subscription("past_due"))), { id: "evt_9", type: "payment.failed", subRef: "subs_7" });
  assert.deepEqual(toBillingEvent(evt("subscription.unpaid", subscription("unpaid"))), { id: "evt_9", type: "subscription.ended", subRef: "subs_7" });
  assert.deepEqual(toBillingEvent(evt("subscription.updated", subscription("cancelled"))), { id: "evt_9", type: "subscription.canceled", subRef: "subs_7" });
  assert.deepEqual(toBillingEvent(evt("subscription.updated", subscription("incomplete_cancelled"))), { id: "evt_9", type: "subscription.canceled", subRef: "subs_7" });
  assert.deepEqual(toBillingEvent(evt("subscription.invoice.created", invoice("draft"))), { id: "evt_9", type: "renewal.upcoming", subRef: "subs_7", invoiceId: "inv_5" });
  assert.deepEqual(toBillingEvent(evt("subscription.invoice.finalized", invoice("open"))), { id: "evt_9", type: "renewal.upcoming", subRef: "subs_7", invoiceId: "inv_5" });
});

test("PayMongo events we don't act on, or can't read, are ignored", () => {
  assert.equal(toBillingEvent(evt("subscription.updated", subscription("active"))), null);
  assert.equal(toBillingEvent(evt("subscription.activated", subscription("active"))), null);
  assert.equal(toBillingEvent(evt("payment.paid", { id: "pay_1", type: "payment", attributes: {} })), null);
  assert.equal(toBillingEvent(evt("subscription.invoice.paid", { id: "inv_5", attributes: { amount: 29900 } })), null);
  assert.equal(toBillingEvent(evt("subscription.invoice.paid", { id: "inv_5", attributes: { resource_id: "subs_7" } })), null);
  assert.equal(toBillingEvent({}), null);
  assert.equal(toBillingEvent(null), null);
  assert.equal(toBillingEvent("x"), null);
});

test("an owner's name is split for PayMongo, with the email as a last resort", () => {
  assert.deepEqual(splitName("Juan dela Cruz", "j@x.ph"), { first: "Juan", last: "dela Cruz" });
  assert.deepEqual(splitName("  Maria  ", "m@x.ph"), { first: "Maria", last: "Maria" });
  assert.deepEqual(splitName("", "nena.santos@x.ph"), { first: "nena.santos", last: "nena.santos" });
  assert.deepEqual(splitName("A".repeat(300) + " B", "a@x.ph").first.length, 100);
});

// A fake PayMongo: answers each call from a list of [method path, status, body] and records what was sent.
function fake(routes: [string, number, unknown][]) {
  const sent: { method: string; path: string; body: unknown; auth: string | null }[] = [];
  const f = (async (url: string | URL, init: RequestInit = {}) => {
    const u = new URL(String(url));
    const method = init.method ?? "GET";
    sent.push({ method, path: u.pathname + u.search, body: init.body ? JSON.parse(String(init.body)) : null, auth: new Headers(init.headers).get("authorization") });
    const r = routes.find(([k]) => k === method + " " + u.pathname + u.search);
    if (!r) return new Response(JSON.stringify({ errors: [{ code: "resource_not_found", detail: "no route" }] }), { status: 404 });
    return new Response(JSON.stringify(r[2]), { status: r[1] });
  }) as typeof fetch;
  return { f, sent };
}

test("PayMongo calls use the secret key and PayMongo's body shape", async () => {
  const { f, sent } = fake([
    ["POST /v1/subscriptions/plans", 200, { data: { id: "plan_1" } }],
    ["POST /v1/subscriptions", 200, { data: { id: "subs_7", attributes: { status: "incomplete", latest_invoice: { id: "inv_1", status: "open", amount: 29900, payment_intent: { id: "pi_1", status: "awaiting_payment_method" } } } } }],
  ]);
  const pm = paymongoClient("sk_test_k", "https://api.paymongo.test", f);
  assert.equal(await pm.createPlan("pro", "month", 299), "plan_1");
  assert.equal(sent[0]!.auth, "Basic " + btoa("sk_test_k:"));
  assert.deepEqual(sent[0]!.body, { data: { attributes: { amount: 29900, currency: "PHP", interval: "monthly", interval_count: 1, name: "Aqona Pro (monthly)", description: "Aqona Pro, billed monthly" } } });
  assert.equal((await pm.createSubscription("cus_1", "plan_1")).id, "subs_7");
  assert.deepEqual(sent[1]!.body, { data: { attributes: { customer_id: "cus_1", plan_id: "plan_1" } } });
  await assert.rejects(pm.changePlan("subs_7", "plan_2"), /PayMongo/);
});

test("a customer PayMongo already has is found by email", async () => {
  const { f, sent } = fake([
    ["POST /v1/customers", 400, { errors: [{ code: "parameter_invalid", detail: "email already exists" }] }],
    ["GET /v1/customers?email=j%40x.ph", 200, { data: [{ id: "cus_old" }] }],
  ]);
  const pm = paymongoClient("sk_test_k", "https://api.paymongo.test", f);
  assert.equal(await pm.customer({ first: "Juan", last: "Cruz", email: "j@x.ph" }), "cus_old");
  assert.deepEqual(sent[0]!.body, { data: { attributes: { first_name: "Juan", last_name: "Cruz", email: "j@x.ph", default_device: "email" } } });
});

test("what the checkout needs: the payment's client key and whether the first invoice is paid", async () => {
  const { f } = fake([
    ["GET /v1/subscriptions/subs_7", 200, { data: { id: "subs_7", attributes: { status: "incomplete", latest_invoice: { id: "inv_1", status: "open", amount: 29900, payment_intent: { id: "pi_1", status: "awaiting_payment_method" } } } } }],
    ["GET /v1/payment_intents/pi_1", 200, { data: { id: "pi_1", attributes: { client_key: "pi_1_client_abc", status: "awaiting_payment_method", last_payment_error: { failed_message: "Card declined" } } } }],
  ]);
  const pm = paymongoClient("sk_test_k", "https://api.paymongo.test", f);
  assert.deepEqual(await pm.subscription("subs_7"), { status: "incomplete", invoice: { id: "inv_1", status: "open", amountPhp: 299, paidAt: null }, paymentIntentId: "pi_1" });
  assert.deepEqual(await pm.paymentIntent("pi_1"), { clientKey: "pi_1_client_abc", status: "awaiting_payment_method", error: "Card declined" });
});

test("cancelling at PayMongo is safe to repeat", async () => {
  const gone = fake([]);
  await paymongoClient("sk_test_k", "https://api.paymongo.test", gone.f).cancel("subs_x");
  const done = fake([
    ["POST /v1/subscriptions/subs_7/cancel", 400, { errors: [{ code: "subscription_cancelled" }] }],
    ["GET /v1/subscriptions/subs_7", 200, { data: { id: "subs_7", attributes: { status: "cancelled" } } }],
  ]);
  await paymongoClient("sk_test_k", "https://api.paymongo.test", done.f).cancel("subs_7");
  assert.deepEqual(done.sent[0]!.body, { data: { attributes: { cancellation_reason: "other" } } });
  const live = fake([
    ["POST /v1/subscriptions/subs_7/cancel", 500, { errors: [{ code: "server_error" }] }],
    ["GET /v1/subscriptions/subs_7", 200, { data: { id: "subs_7", attributes: { status: "active" } } }],
  ]);
  await assert.rejects(paymongoClient("sk_test_k", "https://api.paymongo.test", live.f).cancel("subs_7"), /PayMongo/);
});

test("only a checkout PayMongo still waits on can be paid again", () => {
  assert.equal(stillPayable("incomplete"), true);
  for (const st of ["incomplete_cancelled", "cancelled", "active", "past_due", "unpaid", ""]) assert.equal(stillPayable(st), false, st);
});

test("PayMongo unreachable (no reply at all) is a PayMongo error, not a crash", async () => {
  const down = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
  await assert.rejects(paymongoClient("sk_test_k", "https://api.paymongo.test", down).subscription("subs_1"), (e: unknown) => e instanceof PayMongoError && e.status === 503);
  const html = (async () => new Response("<html>bad gateway</html>", { status: 502 })) as typeof fetch;
  await assert.rejects(paymongoClient("sk_test_k", "https://api.paymongo.test", html).subscription("subs_1"), (e: unknown) => e instanceof PayMongoError && e.status === 502);
});

test("a paid invoice's time comes from PayMongo", async () => {
  const { f } = fake([["GET /v1/subscriptions/subs_7", 200, { data: { id: "subs_7", attributes: { status: "active", latest_invoice: { id: "inv_2", status: "paid", amount: 29900, updated_at: 1_700_000_000 } } } }]]);
  assert.equal((await paymongoClient("sk_test_k", "https://api.paymongo.test", f).subscription("subs_7")).invoice?.paidAt, 1_700_000_000_000);
});

test("PayMongo that never answers gives up after the time limit (the hourly check can't hang)", async () => {
  // A fetch that waits until it's aborted, like a server that accepts the connection and never replies.
  const f = ((_u: string, init?: RequestInit) => new Promise<Response>((_ok, no) => {
    init?.signal?.addEventListener("abort", () => no(init.signal!.reason));
  })) as unknown as typeof fetch;
  const t = Date.now();
  await assert.rejects(paymongoClient("sk_test_k", "https://api.paymongo.test", f, 50).subscription("subs_x"),
    (e: unknown) => e instanceof PayMongoError && e.status === 503 && e.code === "unreachable");
  assert.ok(Date.now() - t < 2000);
});
