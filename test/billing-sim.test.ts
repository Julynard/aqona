import { test } from "node:test";
import assert from "node:assert/strict";
import { simulated } from "../src/billing/simulated.ts";
import type { Subscription } from "../src/billing/rules.ts";

const sub: Subscription = {
  id: "s1", workspaceId: "ws", provider: "simulated", providerRef: "sim_abc", plan: "max", cycle: "year",
  status: "pending", cancelAtPeriodEnd: false, startsAt: 0, createdAt: 0,
};

test("simulated ids and amounts", () => {
  assert.match(simulated.newRef(), /^sim_[a-f0-9]{24}$/);
  assert.notEqual(simulated.newRef(), simulated.newRef());
  const a = simulated.paidEvent(sub, 123), b = simulated.paidEvent(sub, 123);
  assert.equal(a.type, "payment.paid");
  if (a.type !== "payment.paid" || b.type !== "payment.paid") throw new Error("wrong type");
  assert.equal(a.amountPhp, 9990);
  assert.equal(a.paidAt, 123);
  assert.equal(a.subRef, "sim_abc");
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.paymentId, b.paymentId);
  assert.equal(simulated.checkoutUrl("abc"), "/app/billing/checkout/abc");
  // A checkout's own payment always has the same ids, so paying it twice at once is caught as a repeat.
  const k1 = simulated.paidEvent(sub, 1, "first_s1"), k2 = simulated.paidEvent(sub, 2, "first_s1");
  if (k1.type !== "payment.paid" || k2.type !== "payment.paid") throw new Error("wrong type");
  assert.equal(k1.id, k2.id);
  assert.equal(k1.paymentId, k2.paymentId);
  const e = simulated.event("subscription.ended", sub);
  assert.equal(e.type, "subscription.ended");
  assert.equal(e.subRef, "sim_abc");
});
