// The Free plan's 300 tickets a day is an allowance, not a wall (the home page promises "Busy day? Your queue keeps
// going."): customers keep getting numbers, up to the 999 a day every counter has. Near it, staff and the owner see the count; past it, a nudge to Pro.
// The day a Free counter passes it is recorded once, so Aqona's admins can see which shops outgrow Free.
// The counter and dashboard pages show the same wording (src/pages/staff.html, app.html allowanceNote).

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

/** Records that a counter passed the allowance on `day` (YYYY-MM-DD, Manila). Repeats are ignored. */
export async function recordPassed(db: D1Database, workspaceId: string, queueId: string, day: string, now = Date.now()): Promise<void> {
  await db.prepare('insert or ignore into "ticket_allowance_day" (queue_id, day, workspace_id, at) values (?, ?, ?, ?)').bind(queueId, day, workspaceId, now).run();
}

/** Per shop: on how many days since `sinceDay` a counter passed the allowance, and the last such day. */
export async function passedDays(db: D1Database, sinceDay: string): Promise<Map<string, { days: number; last: string }>> {
  const r = await db.prepare(`select workspace_id as id, count(distinct day) as days, max(day) as last from "ticket_allowance_day"
    where day >= ? group by workspace_id`).bind(sinceDay).all<{ id: string; days: number; last: string }>();
  return new Map(r.results.map((x) => [x.id, { days: x.days, last: x.last }]));
}
