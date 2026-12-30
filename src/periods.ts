// Paid periods in D1 (table plan_period) and the one answer every request needs about a shop's plan:
// its state, its limits, and which counters and staff are over those limits.

import { limitsFor } from "./plans.ts";
import type { Limits } from "./plans.ts";
import { planState } from "./plan-state.ts";
import type { Cycle, Method, PaidPlan, PlanPeriod, PlanState } from "./plan-state.ts";
import { overLimitUserIds, pausedQueueIds } from "./over-limit.ts";
import { queuesOf } from "./queues.ts";
import type { QueueRow } from "./queues.ts";
import { membersOf } from "./team.ts";
import type { MemberRow } from "./team.ts";

export interface PeriodRow extends PlanPeriod {
  workspaceId: string; subscriptionId: string | null; reference: string | null; note: string | null;
  recordedBy: string; createdAt: number; voidedBy: string | null;
}
export interface NewPeriod {
  workspaceId: string; plan: PaidPlan; cycle: Cycle; startsAt: number; endsAt: number; amountPhp: number;
  method: Method; reference: string | null; note: string | null; recordedBy: string;
  /** The billing_subscription this payment came from, if any. */
  subscriptionId?: string | null;
}

const DAY_MS = 86_400_000;
const PLANS: readonly string[] = ["pro", "max"];
const CYCLES: readonly string[] = ["month", "year", "custom"];
const METHODS: readonly string[] = ["paymongo", "simulated", "manual", "comp"];

/** Trimmed and cut to `max`; empty or not text = null (a blank reference must never be stored as ""). */
export const cleanText = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.trim().slice(0, max);
  return s ? s : null;
};

/** Why this period can't be saved, in words for the admin; null when it's fine. */
export function periodProblem(p: NewPeriod): string | null {
  if (!PLANS.includes(p.plan)) return "Pick Pro or Max.";
  if (!CYCLES.includes(p.cycle)) return "Pick monthly, yearly or custom.";
  if (!Number.isInteger(p.amountPhp) || p.amountPhp < 0 || p.amountPhp > 1_000_000) return "Enter the amount in whole pesos.";
  if (!Number.isFinite(p.startsAt) || !Number.isFinite(p.endsAt) || p.endsAt <= p.startsAt) return "The end date must be after the start date.";
  if (p.endsAt - p.startsAt > 2 * 366 * DAY_MS) return "That's longer than 2 years. Check the dates.";
  if (!METHODS.includes(p.method)) return "Unknown payment method.";
  return null;
}

export const PERIOD_COLUMNS = `id, workspace_id as workspaceId, plan, cycle, starts_at as startsAt, ends_at as endsAt, amount_php as amountPhp,
  method, subscription_id as subscriptionId, reference, note, recorded_by as recordedBy, created_at as createdAt,
  voided_at as voidedAt, voided_by as voidedBy`;

/** Every period of a shop, voided ones included, newest start first. */
export async function periodsOf(db: D1Database, workspaceId: string): Promise<PeriodRow[]> {
  const r = await db.prepare(`select ${PERIOD_COLUMNS} from "plan_period" where workspace_id = ? order by starts_at desc, created_at desc`).bind(workspaceId).all<PeriodRow>();
  return r.results;
}

/** Every period of every shop (admin screen), newest record first. */
export async function allPeriods(db: D1Database): Promise<PeriodRow[]> {
  const r = await db.prepare(`select ${PERIOD_COLUMNS} from "plan_period" order by created_at desc`).all<PeriodRow>();
  return r.results;
}

/**
 * Saves a period. `seen`: the shop's periods its dates were worked out from; when another period was added or voided
 * since, nothing is saved and the answer is "changed" (work the dates out again), so two payments at once can't both
 * take the same paid time. Checked in the same statement as the insert.
 */
export async function insertPeriod(db: D1Database, p: NewPeriod, now?: number): Promise<{ id: string } | { error: "duplicate" }>;
export async function insertPeriod(db: D1Database, p: NewPeriod, now: number, seen: readonly PlanPeriod[]): Promise<{ id: string } | { error: "duplicate" | "changed" }>;
export async function insertPeriod(db: D1Database, p: NewPeriod, now = Date.now(), seen?: readonly PlanPeriod[]): Promise<{ id: string } | { error: "duplicate" | "changed" }> {
  const id = crypto.randomUUID();
  const values = [id, p.workspaceId, p.plan, p.cycle, p.startsAt, p.endsAt, p.amountPhp, p.method, p.subscriptionId ?? null, p.reference, p.note, p.recordedBy, now];
  const unchanged = seen ? ' where (select count(*) from "plan_period" where workspace_id = ?) = ? and (select count(*) from "plan_period" where workspace_id = ? and voided_at is not null) = ?' : "";
  if (seen) values.push(p.workspaceId, seen.length, p.workspaceId, seen.filter((x) => x.voidedAt !== null).length);
  try {
    const r = await db.prepare(`insert into "plan_period" (id, workspace_id, plan, cycle, starts_at, ends_at, amount_php, method, subscription_id, reference, note, recorded_by, created_at)
      select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${unchanged}`).bind(...values).run();
    if (seen && r.meta.changes === 0) return { error: "changed" };
  } catch (e) {
    if (/UNIQUE/i.test(String((e as Error)?.message ?? e))) return { error: "duplicate" };
    throw e;
  }
  return { id };
}

/** Marks a record as a mistake. The row stays (with who voided it and when) but no longer counts. */
export async function voidPeriod(db: D1Database, id: string, by: string, now = Date.now()): Promise<"ok" | "missing" | "already"> {
  const r = await db.prepare('update "plan_period" set voided_at = ?, voided_by = ? where id = ? and voided_at is null').bind(now, by, id).run();
  if (r.meta.changes) return "ok";
  return (await db.prepare('select 1 as x from "plan_period" where id = ?').bind(id).first()) ? "already" : "missing";
}

export interface ShopAccess { state: PlanState; limits: Limits; paused: Set<string>; overLimit: Set<string> }

/** The rows a shop's plan and limits are worked out from. */
export interface ShopRows { periods: PeriodRow[]; queues: QueueRow[]; members: MemberRow[] }
export async function shopRows(db: D1Database, workspaceId: string): Promise<ShopRows> {
  const [periods, queues, members] = await Promise.all([periodsOf(db, workspaceId), queuesOf(db, workspaceId), membersOf(db, workspaceId)]);
  return { periods, queues, members };
}

/** A shop's plan right now, its limits, its paused counters and its staff over the limit. */
export const shopAccess = async (db: D1Database, workspaceId: string, now = Date.now()): Promise<ShopAccess> =>
  accessFrom(await shopRows(db, workspaceId), now);

export function accessFrom({ periods, queues, members }: ShopRows, now: number): ShopAccess {
  const state = planState(periods, now);
  const limits = limitsFor(state.plan);
  return { state, limits, paused: pausedQueueIds(queues, limits.queues), overLimit: overLimitUserIds(members, limits.people) };
}
