// Subscriptions and provider events in D1 (tables billing_subscription and billing_event, migration 0007).

import type { BillingEvent, KnownPrice, Provider, Subscription } from "./rules.ts";

interface SubRow {
  id: string; workspaceId: string; provider: Provider; providerRef: string; plan: Subscription["plan"]; cycle: Subscription["cycle"];
  status: Subscription["status"]; cancelAtPeriodEnd: number; startsAt: number; createdAt: number;
  nextPlan: Subscription["plan"] | null; nextCycle: Subscription["cycle"] | null; renewalNoticeAt: number | null; nextChargeAt: number | null;
}

const COLUMNS = `id, workspace_id as workspaceId, provider, provider_ref as providerRef, plan, cycle, status,
  cancel_at_period_end as cancelAtPeriodEnd, starts_at as startsAt, created_at as createdAt, next_plan as nextPlan, next_cycle as nextCycle,
  renewal_notice_at as renewalNoticeAt, next_charge_at as nextChargeAt`;
const toSub = ({ nextPlan, nextCycle, ...r }: SubRow): Subscription =>
  ({ ...r, cancelAtPeriodEnd: !!r.cancelAtPeriodEnd, next: nextPlan && nextCycle ? { plan: nextPlan, cycle: nextCycle } : null });

/** A shop's subscriptions, newest first. */
export async function subscriptionsOf(db: D1Database, workspaceId: string): Promise<Subscription[]> {
  const r = await db.prepare(`select ${COLUMNS} from "billing_subscription" where workspace_id = ? order by created_at desc`).bind(workspaceId).all<SubRow>();
  return r.results.map(toSub);
}

export async function subscriptionById(db: D1Database, id: string): Promise<Subscription | null> {
  const r = await db.prepare(`select ${COLUMNS} from "billing_subscription" where id = ?`).bind(id).first<SubRow>();
  return r ? toSub(r) : null;
}

export async function subscriptionByRef(db: D1Database, provider: Provider, ref: string): Promise<Subscription | null> {
  const r = await db.prepare(`select ${COLUMNS} from "billing_subscription" where provider = ? and provider_ref = ?`).bind(provider, ref).first<SubRow>();
  return r ? toSub(r) : null;
}

export async function insertSubscription(db: D1Database, s: Omit<Subscription, "createdAt">, createdBy: string, now = Date.now()): Promise<void> {
  await db.prepare('insert into "billing_subscription" (id, workspace_id, provider, provider_ref, plan, cycle, status, cancel_at_period_end, starts_at, created_by, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(s.id, s.workspaceId, s.provider, s.providerRef, s.plan, s.cycle, s.status, s.cancelAtPeriodEnd ? 1 : 0, s.startsAt, createdBy, now, now).run();
}

export async function setSubscription(db: D1Database, id: string, patch: Partial<Pick<Subscription, "status" | "cancelAtPeriodEnd" | "plan" | "cycle" | "next" | "renewalNoticeAt" | "nextChargeAt">>, now = Date.now()): Promise<void> {
  const sets: string[] = [], vals: unknown[] = [];
  if (patch.status !== undefined) { sets.push("status = ?"); vals.push(patch.status); }
  if (patch.cancelAtPeriodEnd !== undefined) { sets.push("cancel_at_period_end = ?"); vals.push(patch.cancelAtPeriodEnd ? 1 : 0); }
  if (patch.plan !== undefined) { sets.push("plan = ?"); vals.push(patch.plan); }
  if (patch.cycle !== undefined) { sets.push("cycle = ?"); vals.push(patch.cycle); }
  if (patch.nextChargeAt !== undefined) { sets.push("next_charge_at = ?"); vals.push(patch.nextChargeAt); }
  if (patch.renewalNoticeAt !== undefined) { sets.push("renewal_notice_at = ?"); vals.push(patch.renewalNoticeAt); }
  if (patch.next !== undefined) { sets.push("next_plan = ?", "next_cycle = ?"); vals.push(patch.next?.plan ?? null, patch.next?.cycle ?? null); }
  if (!sets.length) return;
  await db.prepare(`update "billing_subscription" set ${sets.join(", ")}, updated_at = ? where id = ?`).bind(...vals, now, id).run();
}

/** An id a provider gave us earlier (a PayMongo plan or customer), or null. */
export async function getRef(db: D1Database, provider: Provider, kind: string, key: string): Promise<string | null> {
  const r = await db.prepare('select ref from "billing_ref" where provider = ? and kind = ? and key = ?').bind(provider, kind, key).first<{ ref: string }>();
  return r?.ref ?? null;
}
export async function setRef(db: D1Database, provider: Provider, kind: string, key: string, ref: string, now = Date.now()): Promise<void> {
  await db.prepare('insert or replace into "billing_ref" (provider, kind, key, ref, created_at) values (?, ?, ?, ?, ?)').bind(provider, kind, key, ref, now).run();
}

/** Every price a provider plan was made with (keys like "pro_month_299"), so old prices are still recognised. */
export async function knownPrices(db: D1Database, provider: Provider): Promise<KnownPrice[]> {
  const r = await db.prepare('select key from "billing_ref" where provider = ? and kind = ?').bind(provider, "plan").all<{ key: string }>();
  return r.results.flatMap(({ key }) => {
    const [plan, cycle, amount] = key.split("_");
    return (plan === "pro" || plan === "max") && (cycle === "month" || cycle === "year") && amount && /^\d+$/.test(amount) ? [{ plan, cycle, amountPhp: Number(amount) }] : [];
  });
}

/** A provider's checkouts not paid yet (status pending). */
export async function pendingCheckouts(db: D1Database, provider: Provider): Promise<Subscription[]> {
  const r = await db.prepare(`select ${COLUMNS} from "billing_subscription" where provider = ? and status = 'pending'`).bind(provider).all<SubRow>();
  return r.results.map(toSub);
}

/** A provider's renewing subscriptions (active or past due), with the end of their own paid time. */
export async function renewingSubscriptions(db: D1Database, provider: Provider): Promise<{ sub: Subscription; ownEndsAt: number | null }[]> {
  const r = await db.prepare(`select ${COLUMNS}, (select max(p.ends_at) from "plan_period" p where p.subscription_id = s.id and p.voided_at is null) as ownEndsAt
    from "billing_subscription" s where provider = ? and status in ('active', 'past_due')`).bind(provider).all<SubRow & { ownEndsAt: number | null }>();
  return r.results.map(({ ownEndsAt, ...row }) => ({ sub: toSub(row), ownEndsAt }));
}

/** Whether a provider payment (by its reference, e.g. a PayMongo invoice id) is already recorded. */
export async function paymentRecorded(db: D1Database, provider: Provider, reference: string): Promise<boolean> {
  return !!(await db.prepare('select 1 as x from "plan_period" where method = ? and reference = ?').bind(provider, reference).first());
}

/** Whether this event was already handled (it is marked only after it was handled in full). */
export async function eventSeen(db: D1Database, provider: Provider, id: string): Promise<boolean> {
  return !!(await db.prepare('select 1 as x from "billing_event" where provider = ? and id = ?').bind(provider, id).first());
}

/** Marks an event as handled. false = it was already marked. */
export async function recordEvent(db: D1Database, provider: Provider, ev: BillingEvent, now = Date.now()): Promise<boolean> {
  const r = await db.prepare('insert or ignore into "billing_event" (provider, id, type, received_at, raw) values (?, ?, ?, ?, ?)')
    .bind(provider, ev.id, ev.type, now, JSON.stringify(ev)).run();
  return r.meta.changes > 0;
}

/**
 * The admin's time machine (test payments only): as if the clock jumped, every simulated period of the shop that
 * runs past `endsAt` now ends then, so grace and pausing can be tried without waiting a month.
 * Never touches manual, free-time or real payments.
 */
export async function endSimulatedTime(db: D1Database, workspaceId: string, endsAt: number): Promise<number> {
  const r = await db.prepare(`update "plan_period" set ends_at = ?1, starts_at = min(starts_at, ?1 - 86400000)
    where workspace_id = ?2 and method = 'simulated' and voided_at is null and ends_at > ?1`)
    .bind(endsAt, workspaceId).run();
  return r.meta.changes;
}
