import { isSuperadmin } from "./access.ts";
import type { Role } from "./access.ts";
import { KIND_SQL, parseKind } from "./place-kind.ts";
import type { PlaceKind } from "./place-kind.ts";

// The list of queues (D1). A queue's live data is in its Durable Object, addressed by idFromName(queue.id).

export interface QueueRow { id: string; workspace_id: string; slug: string; name: string; created_at: number; /** Aqona turned the shop off (slug lookups only). */ blocked?: boolean;
  /** The place's kind (slug lookups only; null = not set, an older shop). Picks the words customers see. */ kind?: PlaceKind | null }

// Slug lookups are cached briefly per isolate: every customer request needs one.
// A deleted queue may still be found here for up to CACHE_MS in other isolates; its Durable Object then answers 410.
// The same goes for turning a shop off or on: other isolates see it within CACHE_MS.
const CACHE_MS = 30_000;
const CACHE_MAX = 5000;
const cache = new Map<string, { row: QueueRow | null; at: number }>();

export async function findQueueBySlug(db: D1Database, slug: string, now = Date.now()): Promise<QueueRow | null> {
  const hit = cache.get(slug);
  if (hit && now - hit.at < CACHE_MS) return hit.row;
  // Whether Aqona turned the shop off, and the kind of place, ride along, so no request needs another read for them.
  // A changed kind reaches customers within CACHE_MS.
  const found = await db.prepare(`select queue.id, queue.workspace_id, queue.slug, queue.name, queue.created_at,
    exists(select 1 from "shop_block" b where b.workspace_id = queue.workspace_id) as blocked, ${KIND_SQL} as kind
    from queue left join "organization" o on o.id = queue.workspace_id where queue.slug = ?`).bind(slug)
    .first<Omit<QueueRow, "blocked" | "kind"> & { blocked: number; kind: string | null }>();
  const row: QueueRow | null = found ? { ...found, blocked: !!found.blocked, kind: parseKind(found.kind) } : null;
  cache.set(slug, { row, at: now });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!); // made-up addresses can't fill the memory
  return row;
}

export function forgetSlug(slug: string): void { cache.delete(slug); }

/** In use, or used before by a deleted queue (addresses are never reused). */
export async function slugTaken(db: D1Database, slug: string): Promise<boolean> {
  return !!(await db.prepare("select 1 as x from queue where slug = ?1 union all select 1 from deleted_slug where slug = ?1 limit 1").bind(slug).first());
}

export async function memberRole(db: D1Database, userId: string, workspaceId: string): Promise<string | null> {
  const r = await db.prepare('select role from "member" where "userId" = ? and "organizationId" = ?').bind(userId, workspaceId).first<{ role: string }>();
  return r?.role ?? null;
}

/** This person's role for a workspace: superadmin first, else their member role, else null (not on the team). */
export async function roleIn(env: Env, user: { id: string; email: string }, workspaceId: string): Promise<Role | null> {
  if (isSuperadmin(user.email, env.SUPERADMIN_EMAILS)) return "superadmin";
  const r = await memberRole(env.DB, user.id, workspaceId);
  return r === "owner" || r === "admin" || r === "member" ? r : null;
}

export async function queuesOf(db: D1Database, workspaceId: string): Promise<QueueRow[]> {
  const r = await db.prepare("select id, workspace_id, slug, name, created_at from queue where workspace_id = ? order by created_at").bind(workspaceId).all<QueueRow>();
  return r.results;
}

/** Null when the place already has `limit` counters (checked in the same statement, so two adds at once can't pass it). */
export async function createQueue(db: D1Database, workspaceId: string, name: string, slug: string, now = Date.now(), limit = Infinity): Promise<QueueRow | null> {
  const row: QueueRow = { id: crypto.randomUUID(), workspace_id: workspaceId, slug, name, created_at: now };
  const capped = Number.isFinite(limit);
  const r = await db.prepare(`insert into queue (id, workspace_id, slug, name, created_at) select ?, ?, ?, ?, ?${capped ? " where (select count(*) from queue where workspace_id = ?) < ?" : ""}`)
    .bind(row.id, row.workspace_id, row.slug, row.name, row.created_at, ...(capped ? [workspaceId, limit] : [])).run();
  if (capped && r.meta.changes === 0) return null;
  forgetSlug(slug);
  return row;
}

/**
 * Make a counter: its row, then its queue's setup (`init`, the call to the queue's /internal/init). When the setup is
 * refused or the call fails, the row is removed again, so no counter is left whose pages only say "doesn't exist".
 * Nothing was printed yet, so the address isn't kept as used (unlike deleteQueueRow). A queue object that was set up
 * but whose answer was lost is never addressed again (its id is random). "full": the place already has `limit` counters.
 */
export async function makeQueue(db: D1Database, workspaceId: string, name: string, slug: string, init: (row: QueueRow) => Promise<Response>, now = Date.now(), limit = Infinity): Promise<QueueRow | "full" | null> {
  const row = await createQueue(db, workspaceId, name, slug, now, limit);
  if (!row) return "full";
  let problem: string;
  try {
    const res = await init(row);
    if (res.ok) return row;
    problem = `status ${res.status}`;
  } catch (e) {
    problem = e instanceof Error ? e.message : String(e);
  }
  console.error(`counter setup failed (${problem}); removing counter ${row.id} (${slug})`);
  await db.prepare("delete from queue where id = ?").bind(row.id).run();
  forgetSlug(slug);
  return null;
}

export async function renameQueue(db: D1Database, id: string, name: string): Promise<void> {
  await db.prepare("update queue set name = ? where id = ?").bind(name, id).run();
}

export async function deleteQueueRow(db: D1Database, row: QueueRow, now = Date.now()): Promise<void> {
  await db.batch([
    db.prepare("insert or ignore into deleted_slug (slug, deleted_at) values (?, ?)").bind(row.slug, now),
    db.prepare("delete from queue where id = ?").bind(row.id),
  ]);
  forgetSlug(row.slug);
}
