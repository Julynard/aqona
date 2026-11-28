// The simulated (test) payment provider: acts out what PayMongo will do, with no money and no outside calls.
// Its checkout is a page inside Aqona; its events are made inside the Worker (that page, the admin time machine)
// and passed straight to applyBillingEvent. It has no public webhook, so nothing can be forged from outside.

import { PRICES } from "../plans.ts";
import type { BillingEvent, Subscription } from "./rules.ts";

const hex = (bytes: number): string => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");

export const simulated = {
  newRef: (): string => "sim_" + hex(12),
  checkoutUrl: (subId: string): string => "/app/billing/checkout/" + subId,
  /** Our own subscription row is the only record, so there's nothing to tell a provider. */
  async cancel(_ref: string, _atPeriodEnd: boolean): Promise<void> {},
  async resume(_ref: string): Promise<void> {},
  /** `key` fixes the ids (a checkout's own payment), so the same payment sent twice is caught as a repeat. */
  paidEvent: (sub: Subscription, now: number, key?: string): BillingEvent =>
    ({ id: "simevt_" + (key ?? crypto.randomUUID()), type: "payment.paid", subRef: sub.providerRef, paymentId: "simpay_" + (key ?? crypto.randomUUID()), amountPhp: PRICES[sub.plan][sub.cycle], paidAt: now }),
  event: (type: "payment.failed" | "subscription.activated" | "subscription.canceled" | "subscription.ended", sub: Subscription, key?: string): BillingEvent =>
    ({ id: "simevt_" + (key ?? crypto.randomUUID()), type, subRef: sub.providerRef }),
};
