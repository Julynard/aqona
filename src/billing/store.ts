// Subscriptions and provider events in D1 (tables billing_subscription and billing_event, migration 0007).

import type { BillingEvent, Provider, Subscription } from "./rules.ts";

interface SubRow { id: string; workspaceId: string; provider: Provider; providerRef: string; plan: Subscription["plan"]; cycle: Subscription["cycle"]; status: Subscription["status"]; cancelAtPeriodEnd: number; startsAt: number; createdAt: number }

const COLUMNS = `id, workspace_id as workspaceId, provider, provider_ref as providerRef, plan, cycle, status,
  cancel_at_period_end as cancelAtPeriodEnd, starts_at as startsAt, created_at as createdAt`;
const toSub = (r: SubRow): Subscription => ({ ...r, cancelAtPeriodEnd: !!r.cancelAtPeriodEnd });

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

export async function setSubscription(db: D1Database, id: string, patch: Partial<Pick<Subscription, "status" | "cancelAtPeriodEnd">>, now = Date.now()): Promise<void> {
  const sets: string[] = [], vals: unknown[] = [];
  if (patch.status !== undefined) { sets.push("status = ?"); vals.push(patch.status); }
  if (patch.cancelAtPeriodEnd !== undefined) { sets.push("cancel_at_period_end = ?"); vals.push(patch.cancelAtPeriodEnd ? 1 : 0); }
  if (!sets.length) return;
  await db.prepare(`update "billing_subscription" set ${sets.join(", ")}, updated_at = ? where id = ?`).bind(...vals, now, id).run();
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
