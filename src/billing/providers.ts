// The payment providers' own calls, and the PayMongo ids we reuse (plans, customers).

import { PRICES } from "../plans.ts";
import type { PaidPlan } from "../plan-state.ts";
import type { Provider } from "./rules.ts";
import { simulated } from "./simulated.ts";
import { paymongoClient, splitName } from "./paymongo.ts";
import type { PayMongoClient } from "./paymongo.ts";
import { getRef, setRef } from "./store.ts";

/** Cancel or resume auto-renew at the provider. */
export interface ProviderApi {
  cancel(ref: string, atPeriodEnd: boolean): Promise<void>;
  resume(ref: string): Promise<void>;
}

/** PayMongo with this deployment's secret key, or null when there is none. */
export function paymongoOf(env: Env): PayMongoClient | null {
  const key = env.PAYMONGO_SECRET_KEY;
  return key?.startsWith("sk_") ? paymongoClient(key, env.PAYMONGO_API_URL || undefined) : null;
}
export const paymongoLive = (env: Env): boolean => !!env.PAYMONGO_SECRET_KEY?.startsWith("sk_live_");
/** Note on payments made with a PayMongo test key: they never count as money received. */
export const PAYMONGO_TEST_NOTE = "PayMongo test mode (no real money)";

/**
 * null = this deployment can't reach that provider, so its subscriptions can't be changed (never only in our
 * database). PayMongo cancels at once, so a cancel "at the period end" waits for the next invoice notice
 * (src/billing/events.ts); resuming before then needs nothing at PayMongo.
 */
export function providerApi(env: Env, p: Provider): ProviderApi | null {
  if (p === "simulated") return simulated;
  const pm = paymongoOf(env);
  if (!pm) return null;
  return {
    cancel: async (ref, atPeriodEnd) => { if (!atPeriodEnd) await pm.cancel(ref); },
    resume: async () => {},
  };
}

/** The PayMongo plan for this plan, cycle and today's price (made once, then reused). */
export async function paymongoPlanId(env: Env, pm: PayMongoClient, plan: PaidPlan, cycle: "month" | "year"): Promise<string> {
  const amount = PRICES[plan][cycle], key = `${plan}_${cycle}_${amount}`;
  const known = await getRef(env.DB, "paymongo", "plan", key);
  if (known) return known;
  const id = await pm.createPlan(plan, cycle, amount);
  await setRef(env.DB, "paymongo", "plan", key, id);
  return id;
}

/** The owner as a PayMongo customer (made once per person). Sends PayMongo their name and email only. */
export async function paymongoCustomerId(env: Env, pm: PayMongoClient, user: { id: string; email: string; name: string }): Promise<string> {
  const known = await getRef(env.DB, "paymongo", "customer", user.id);
  if (known) return known;
  const id = await pm.customer({ ...splitName(user.name ?? "", user.email), email: user.email });
  await setRef(env.DB, "paymongo", "customer", user.id, id);
  return id;
}
