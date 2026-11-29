// The Free plan's 300 tickets a day is an allowance, not a wall (the home page promises "Busy day? Your queue keeps
// going."): customers keep getting numbers, up to the 999 a day every counter has. Near it, staff and the owner see the count; past it, a nudge to Pro.
// The day a Free counter passes it is recorded once, so Aqona's admins can see which shops outgrow Free.
// The counter page has a copy of allowanceNote (src/pages/staff.html) and the dashboard shows the "passed" line
// (src/pages/app.html); test/ticket-allowance.test.ts keeps their wording in step with this file.

/** How close to the allowance the count starts showing. */
export const NEAR_ALLOWANCE = 50;

/** Whether this ticket is the one that passes the day's allowance (so the day is recorded once). */
export function passedAllowance(ticketNum: number, limit: number | null): boolean {
  return limit !== null && ticketNum === limit + 1;
}

/** What staff and the owner see near or past the allowance, or null. */
export function allowanceNote(count: number, limit: number | null): { over: boolean; text: string } | null {
  if (limit === null || count < limit - NEAR_ALLOWANCE) return null;
  return count > limit
    ? { over: true, text: `You passed ${limit} tickets today. Pro has no daily limit.` }
    : { over: false, text: `${count} of ${limit} tickets today.` };
}

/**
 * Records that a counter passed the allowance on `day` (YYYY-MM-DD). Repeats are ignored. The day is the Manila
 * date, not the counter's own business day: a counter that resets late at night (or in another time zone) can
 * have two business days land on one date, so admins may see a day fewer than really happened.
 */
export async function recordPassed(db: D1Database, workspaceId: string, queueId: string, day: string, now = Date.now()): Promise<void> {
  await db.prepare('insert or ignore into "ticket_allowance_day" (queue_id, day, workspace_id, at) values (?, ?, ?, ?)').bind(queueId, day, workspaceId, now).run();
}

/**
 * Per shop: on how many days since `sinceDay` (inclusive) a counter passed the allowance, and the last such day.
 * Only `workspaceId` when given. A failure (e.g. the table isn't there yet) gives an empty answer, so the admin
 * screen still loads.
 */
export async function passedDays(db: D1Database, sinceDay: string, workspaceId?: string): Promise<Map<string, { days: number; last: string }>> {
  try {
    const r = await db.prepare(`select workspace_id as id, count(distinct day) as days, max(day) as last from "ticket_allowance_day"
      where day >= ?${workspaceId ? " and workspace_id = ?" : ""} group by workspace_id`).bind(...(workspaceId ? [sinceDay, workspaceId] : [sinceDay])).all<{ id: string; days: number; last: string }>();
    return new Map(r.results.map((x) => [x.id, { days: x.days, last: x.last }]));
  } catch (e) {
    console.error("ticket allowance: couldn't read the days", e instanceof Error ? e.message : e);
    return new Map();
  }
}
