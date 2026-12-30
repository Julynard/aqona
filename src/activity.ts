// Activity log (Pro and Max): who did what at the counter, and when. Ticket numbers only: customer
// names are never written here, so nothing personal outlives the day.

/** Set by the Worker on staff requests: the signed-in person's name (URI-encoded). Never trusted from outside. */
export const ACTOR_HEADER = "X-Aqona-Actor";

export type EventKind = "join" | "notify" | "coming" | "done" | "remove" | "noshow" | "newday" | "autoreset" | "settings" | "clearwaiting" | "priorityoff" | "priorityon";

/** place: the serving window a Notify called to ("" or missing when the counter has one). */
export interface LogEvent { at: number; kind: EventKind; num: number | null; actor: string; place?: string }

/** What each event says on the screen and in the CSV, and who it shows when no one signed in did it. */
export const EVENT_TEXT: Record<EventKind, { what: string; who: string }> = {
  join: { what: "Took a number", who: "Customer" },
  notify: { what: "Notified", who: "" },
  coming: { what: "Tapped “I'm on my way”", who: "Customer" },
  done: { what: "Marked done", who: "" },
  remove: { what: "Removed the ticket", who: "" },
  noshow: { what: "No show: claim time ran out", who: "Automatic" },
  newday: { what: "Started a new day", who: "" },
  autoreset: { what: "New day (daily reset)", who: "Automatic" },
  settings: { what: "Changed settings", who: "" },
  clearwaiting: { what: "Removed (Clear waiting)", who: "" },
  priorityoff: { what: "Took off priority", who: "" },
  priorityon: { what: "Moved to the priority lane", who: "" },
};

export const ACTIONS_LOGGED: Record<string, EventKind> = { buzz: "notify", ack: "coming", done: "done", remove: "remove" };

export function decodeActor(v: string | null): string {
  if (!v) return "";
  try { return decodeURIComponent(v).slice(0, 80); } catch { return ""; }
}

export interface LogRow { at: number; counter: string; num: number | null; what: string; who: string }

export function toRows(events: (LogEvent & { counter: string })[]): LogRow[] {
  return events
    .map((e) => ({ at: e.at, counter: e.counter, num: e.num, what: (EVENT_TEXT[e.kind]?.what ?? e.kind) + (e.place ? " · " + e.place : ""), who: e.actor || EVENT_TEXT[e.kind]?.who || "Staff" }))
    .sort((a, b) => b.at - a.at);
}

const csvCell = (v: string): string => {
  // Quote everything; a leading = + - @ would be read as a formula by spreadsheet apps.
  const safe = /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
  return '"' + safe.replace(/"/g, '""') + '"';
};

/** CSV with the shop's local time in the first column. */
export function toCsv(rows: LogRow[], timeZone: string): string {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const lines = rows.map((r) => [fmt.format(new Date(r.at)).replace(",", ""), r.counter, r.num == null ? "" : String(r.num).padStart(3, "0"), r.what, r.who].map(csvCell).join(","));
  return ["Time,Counter,Ticket,What,Who", ...lines].join("\r\n") + "\r\n";
}

/**
 * The last 90 dates with activity, newest first. Steps from one date to the one before it through the index; "select
 * distinct" would read every event of the year (over a million on a busy counter), and the queue waits meanwhile.
 */
export const EVENT_DATES = `WITH RECURSIVE d(date) AS (
  SELECT max(date) FROM events UNION ALL SELECT (SELECT max(date) FROM events WHERE date < d.date) FROM d WHERE d.date IS NOT NULL
) SELECT date FROM d WHERE date IS NOT NULL LIMIT 90`;
