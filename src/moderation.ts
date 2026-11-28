// Abuse protection (backlog D1): customers' reports about a shop, and Aqona's switch to turn a shop off.
// Spec: docs/superpowers/specs/2026-11-29-abuse-protection-design.md. Nothing about the reporter is stored.

export const REPORT_REASONS = {
  fake: "It's fake or a scam",
  offensive: "The name or content is offensive",
  spam: "It's spam",
  other: "Something else",
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;
const DETAILS_MAX = 500;

const isReason = (v: unknown): v is ReportReason => typeof v === "string" && Object.prototype.hasOwnProperty.call(REPORT_REASONS, v);

/** A report from the report page: a known reason, and optional details (trimmed, no control characters). */
export function parseReport(body: unknown): { ok: true; reason: ReportReason; details: string } | { ok: false; error: string } {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  if (!isReason(b.reason)) return { ok: false, error: "Pick what's wrong." };
  const raw = b.details ?? "";
  if (typeof raw !== "string" || raw.length > DETAILS_MAX) return { ok: false, error: "Keep the details under 500 characters." };
  // eslint-disable-next-line no-control-regex
  const details = raw.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, "").trim();
  return { ok: true, reason: b.reason, details };
}

export async function insertReport(db: D1Database, r: { workspaceId: string; queueId: string; reason: ReportReason; details: string }, now = Date.now()): Promise<void> {
  await db.prepare('insert into "shop_report" (id, workspace_id, queue_id, reason, details, created_at) values (?, ?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), r.workspaceId, r.queueId, r.reason, r.details, now).run();
}

/** What's wrong with the reason given for turning a shop off, or null. */
export function blockReasonProblem(reason: unknown): string | null {
  return typeof reason === "string" && reason.trim() && reason.trim().length <= 200 ? null : "Say why, in 200 characters or less.";
}

/**
 * Turns a shop off (`off` true) or back on, and writes it in the shop's switch history. false = it already was.
 * Nothing of the shop is deleted. Callers then drop the cached queue lookups and disconnect the live pages.
 */
export async function setShopOff(db: D1Database, workspaceId: string, off: boolean, by: string, reason: string, now = Date.now()): Promise<boolean> {
  const change = off
    ? db.prepare('insert or ignore into "shop_block" (workspace_id, reason, blocked_by, blocked_at) values (?, ?, ?, ?)').bind(workspaceId, reason, by, now)
    : db.prepare('delete from "shop_block" where workspace_id = ?').bind(workspaceId);
  // One transaction: the history line is written only if the switch changed (changes() of the statement before).
  const [r] = await db.batch([change, db.prepare('insert into "shop_block_event" (id, workspace_id, action, reason, by, at) select ?, ?, ?, ?, ?, ? where changes() > 0')
    .bind(crypto.randomUUID(), workspaceId, off ? "off" : "on", reason, by, now)]);
  return (r?.meta.changes ?? 0) > 0;
}

export interface BlockEvent { action: "off" | "on"; reason: string; by: string; at: number }
export async function blockHistory(db: D1Database, workspaceId: string): Promise<BlockEvent[]> {
  return (await db.prepare('select action, reason, by, at from "shop_block_event" where workspace_id = ? order by at desc').bind(workspaceId).all<BlockEvent>()).results;
}

/** Ids of the shops that are turned off: all of them, or only among `ids`. */
export async function shopsOff(db: D1Database, ids?: readonly string[]): Promise<Set<string>> {
  if (ids && !ids.length) return new Set();
  const q = ids
    ? db.prepare(`select workspace_id as id from "shop_block" where workspace_id in (${ids.map(() => "?").join(", ")})`).bind(...ids)
    : db.prepare('select workspace_id as id from "shop_block"');
  return new Set((await q.all<{ id: string }>()).results.map((r) => r.id));
}

export interface ReportRow {
  id: string; workspaceId: string; reason: ReportReason; details: string; createdAt: number; handledAt: number | null; handledBy: string | null;
  shop: string | null; slug: string | null; counter: string | null; openForShop: number; off: number;
}
/** Reports, newest first: open ones (with how many are open for the same shop) or handled ones. */
export async function reportsList(db: D1Database, state: "open" | "handled", limit = 200): Promise<ReportRow[]> {
  const r = await db.prepare(`select r.id, r.workspace_id as workspaceId, r.reason, r.details, r.created_at as createdAt,
      r.handled_at as handledAt, r.handled_by as handledBy, o.name as shop, q.slug, q.name as counter,
      (select count(*) from "shop_report" r2 where r2.workspace_id = r.workspace_id and r2.handled_at is null) as openForShop,
      exists(select 1 from "shop_block" b where b.workspace_id = r.workspace_id) as off
    from "shop_report" r left join "organization" o on o.id = r.workspace_id left join queue q on q.id = r.queue_id
    where r.handled_at is ${state === "open" ? "null" : "not null"} order by ${state === "open" ? "r.created_at" : "r.handled_at"} desc limit ?`).bind(limit).all<ReportRow>();
  return r.results;
}

/** Marks a report as dealt with. false = no such open report. */
export async function markHandled(db: D1Database, id: string, by: string, now = Date.now()): Promise<boolean> {
  const r = await db.prepare('update "shop_report" set handled_at = ?, handled_by = ? where id = ? and handled_at is null').bind(now, by, id).run();
  return r.meta.changes > 0;
}
