// Food parks: one QR (/p/<slug>) that lists counters of several shops, each with its own owner and its own line.
// Spec: docs/superpowers/specs/2026-12-30-food-park-qr-design.md. The park's owner (Max plan) invites stalls with a
// link; a stall is listed only after its owner accepts, on any plan. The park's owner never gets into a stall's queue.

import { cachedAccess, parkPages } from "./shop-cache.ts";
import { PERIOD_COLUMNS } from "./periods.ts";
import type { PeriodRow } from "./periods.ts";
import { planState } from "./plan-state.ts";
import { limitsFor } from "./plans.ts";
import { pausedQueueIds } from "./over-limit.ts";
import { newInviteId } from "./team.ts";
import type { CounterInfo } from "./pick.ts";

export const PARK_MAX_STALLS = 30;
export type ParkLang = "en" | "fil";
export interface ParkRow { id: string; workspaceId: string; slug: string; name: string; language: ParkLang; token: string }
export interface StallRow { queueId: string; slug: string; counter: string; shop: string; workspaceId: string }
/** One stall on the customers' list. waiting null = its queue didn't answer just now; it's still listed. */
export interface ParkStall { href: string; name: string; waiting: number | null; waitMin: number | null; paused: boolean }
export interface ParkPage { state: "open" | "closed" | "off"; name: string; language: ParkLang; workspaceId: string; stalls: ParkStall[] }

const PARK = "id, workspace_id as workspaceId, slug, name, language, invite_token as token";
const parkBy = (db: D1Database, column: "workspace_id" | "slug" | "invite_token", v: string): Promise<ParkRow | null> =>
  db.prepare(`select ${PARK} from "park" where ${column} = ? and workspace_id is not null`).bind(v).first<ParkRow>();
export const parkOf = (db: D1Database, workspaceId: string) => parkBy(db, "workspace_id", workspaceId);
export const parkBySlug = (db: D1Database, slug: string) => parkBy(db, "slug", slug);
export const parkByToken = (db: D1Database, token: string) => parkBy(db, "invite_token", token);
/** Also true for a deleted shop's park: addresses are never reused. */
export const parkSlugTaken = async (db: D1Database, slug: string): Promise<boolean> =>
  !!(await db.prepare('select 1 as x from "park" where slug = ?').bind(slug).first());

/** False when the shop already has a park (two taps at once), or the address was taken a moment ago. */
export async function createPark(db: D1Database, p: { workspaceId: string; slug: string; name: string; language: ParkLang }, now = Date.now()): Promise<boolean> {
  const r = await db.prepare('insert or ignore into "park" (id, workspace_id, slug, name, language, invite_token, created_at) values (?, ?, ?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), p.workspaceId, p.slug, p.name, p.language, newInviteId(), now).run();
  return r.meta.changes === 1;
}
export async function updatePark(db: D1Database, id: string, name: string, language: ParkLang): Promise<void> {
  await db.prepare('update "park" set name = ?, language = ? where id = ?').bind(name, language, id).run();
}
/** A new invite link; the old one stops working. Stalls already listed stay. */
export async function renewParkLink(db: D1Database, id: string): Promise<string> {
  const token = newInviteId();
  await db.prepare('update "park" set invite_token = ? where id = ?').bind(token, id).run();
  return token;
}

/** Stalls in the park's order. Shops Aqona turned off are left out unless `all`. */
export async function stallsOf(db: D1Database, parkId: string, all = false): Promise<StallRow[]> {
  return (await db.prepare(`select q.id as queueId, q.slug, q.name as counter, o.name as shop, q.workspace_id as workspaceId
    from "park_stall" s join queue q on q.id = s.queue_id join "organization" o on o.id = q.workspace_id
    where s.park_id = ?${all ? "" : ' and not exists (select 1 from "shop_block" b where b.workspace_id = q.workspace_id)'}
    order by s.position, s.added_at`).bind(parkId).all<StallRow>()).results;
}

/** Lists a counter. The 30 limit is checked in the same statement, so two at once can't pass it. */
export async function addStall(db: D1Database, parkId: string, queueId: string, now = Date.now()): Promise<"ok" | "full" | "listed"> {
  const [, r] = await db.batch([
    // Its old park's shop was deleted: that listing no longer counts.
    db.prepare('delete from "park_stall" where queue_id = ? and park_id in (select id from "park" where workspace_id is null)').bind(queueId),
    db.prepare(`insert or ignore into "park_stall" (queue_id, park_id, position, added_at)
      select ?1, ?2, (select coalesce(max(position), 0) + 1 from "park_stall" where park_id = ?2), ?3
      where (select count(*) from "park_stall" where park_id = ?2) < ?4`).bind(queueId, parkId, now, PARK_MAX_STALLS),
  ]);
  if (r!.meta.changes === 1) return "ok";
  return (await db.prepare('select 1 as x from "park_stall" where queue_id = ?').bind(queueId).first()) ? "listed" : "full";
}
/** Takes a counter off a park's list (the park's owner, or with no `parkId`, the stall's own owner). */
export async function removeStall(db: D1Database, queueId: string, parkId?: string): Promise<boolean> {
  const r = await db.prepare(`delete from "park_stall" where queue_id = ?${parkId ? " and park_id = ?" : ""}`).bind(...(parkId ? [queueId, parkId] : [queueId])).run();
  return r.meta.changes > 0;
}

/** What's wrong with a new order (it must name every stall once), or null. */
export function stallOrderProblem(ids: unknown, current: readonly string[]): string | null {
  return Array.isArray(ids) && ids.length === current.length && new Set(ids).size === ids.length && current.every((id) => ids.includes(id))
    ? null : "The list just changed. Reload and try again.";
}
export async function setStallOrder(db: D1Database, parkId: string, ids: readonly string[]): Promise<void> {
  if (ids.length) await db.batch(ids.map((id, i) => db.prepare('update "park_stall" set position = ? where queue_id = ? and park_id = ?').bind(i + 1, id, parkId)));
}

/** Which of a shop's counters are listed in a park: queue id -> the park's name. */
export async function listedIn(db: D1Database, workspaceId: string): Promise<Map<string, string>> {
  const r = await db.prepare(`select s.queue_id as id, p.name from "park_stall" s join "park" p on p.id = s.park_id join queue q on q.id = s.queue_id
    where q.workspace_id = ? and p.workspace_id is not null`).bind(workspaceId).all<{ id: string; name: string }>();
  return new Map(r.results.map((x) => [x.id, x.name]));
}

/**
 * Stalls over their own shop's plan. Read for the whole park at once: 30 stalls asked one by one would pass the free
 * plan's 50 database queries per request.
 */
export async function pausedStalls(db: D1Database, parkId: string, now: number): Promise<Set<string>> {
  const shops = '(select q.workspace_id from "park_stall" s join queue q on q.id = s.queue_id where s.park_id = ?)';
  const [queues, periods] = await Promise.all([
    db.prepare(`select id, workspace_id as ws, created_at from queue where workspace_id in ${shops}`).bind(parkId).all<{ id: string; ws: string; created_at: number }>(),
    db.prepare(`select ${PERIOD_COLUMNS} from "plan_period" where workspace_id in ${shops} order by starts_at desc, created_at desc`).bind(parkId).all<PeriodRow>(),
  ]);
  const out = new Set<string>();
  for (const ws of new Set(queues.results.map((q) => q.ws))) {
    const { plan } = planState(periods.results.filter((x) => x.workspaceId === ws), now);
    for (const id of pausedQueueIds(queues.results.filter((q) => q.ws === ws), limitsFor(plan).queues)) out.add(id);
  }
  return out;
}

/** A stall's queue answered, is gone or turned off, or couldn't be reached. */
export type StallAnswer = CounterInfo | "gone" | null;
/** The customers' list. A stall that couldn't be reached stays on it, without its count. */
export function parkList(rows: readonly StallRow[], answers: readonly StallAnswer[], paused: ReadonlySet<string>): ParkStall[] {
  return rows.flatMap((row, i) => {
    const a = answers[i] ?? null;
    if (a === "gone") return [];
    return [{ href: `/q/${row.slug}`, name: a?.queueName || row.counter || row.shop, waiting: a ? a.waiting : null, waitMin: a ? a.waitMin : null, paused: paused.has(row.queueId) }];
  });
}

/**
 * The park's page, kept 30 s: each fresh one asks every stall's queue once, which would be up to 30 requests per scan
 * otherwise. null = no such park. "closed" = its owner no longer has Max; "off" = Aqona turned its shop off.
 */
export const parkPage = (env: Env, slug: string, now = Date.now()): Promise<ParkPage | null> => parkPages.get(slug, async () => {
  const park = await parkBySlug(env.DB, slug);
  if (!park) return null;
  const page = { name: park.name, language: park.language, workspaceId: park.workspaceId, stalls: [] };
  if (await env.DB.prepare('select 1 as x from "shop_block" where workspace_id = ?').bind(park.workspaceId).first()) return { ...page, state: "off" };
  if ((await cachedAccess(env.DB, park.workspaceId, now)).state.plan !== "max") return { ...page, state: "closed" };
  const [rows, paused] = await Promise.all([stallsOf(env.DB, park.id), pausedStalls(env.DB, park.id, now)]);
  const answers = await Promise.all(rows.map(async (s): Promise<StallAnswer> => {
    const r = await env.QUEUE.get(env.QUEUE.idFromName(s.queueId)).fetch(new Request("https://queue/api/info")).catch(() => null);
    if (r?.ok) return (await r.json()) as CounterInfo;
    return r && [403, 404, 410].includes(r.status) ? "gone" : null;
  }));
  return { ...page, state: "open", stalls: parkList(rows, answers, paused) };
}, now);
