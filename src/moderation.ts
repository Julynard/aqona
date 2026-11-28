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
