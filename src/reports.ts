// Reports (Pro and Max): a summary of each day, kept when the queue starts a new day, plus today's live numbers.
// Pure and synchronous, so it can be unit-tested in Node.

import { zonedParts } from "./reset-time.ts";

export interface DaySummary {
  /** The shop's local date, "YYYY-MM-DD". */
  date: string;
  /** Tickets handed out that day (removed ones included). */
  customers: number;
  served: number;
  noShows: number;
  /** Time from taking a number to the first Notify, summed over the tickets that were called. */
  waitSumMs: number;
  waitCount: number;
  /** Tickets taken in each hour of the day (shop's local time), 0–23. */
  hours: number[];
}

interface TicketLike { createdAt: number; calledAt: number | null; status: string }

const pad2 = (n: number): string => String(n).padStart(2, "0");
export function localDate(ms: number, timeZone: string): string {
  const p = zonedParts(ms, timeZone);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

export function summarizeDay(tickets: TicketLike[], issued: number, dayStartedAt: number, timeZone: string): DaySummary {
  const s: DaySummary = { date: localDate(dayStartedAt, timeZone), customers: Math.max(issued, tickets.length), served: 0, noShows: 0, waitSumMs: 0, waitCount: 0, hours: new Array(24).fill(0) };
  for (const t of tickets) {
    s.hours[zonedParts(t.createdAt, timeZone).hour]! += 1;
    if (t.status === "done") s.served++;
    if (t.status === "noshow") s.noShows++;
    if (t.calledAt != null && t.calledAt >= t.createdAt) { s.waitSumMs += t.calledAt - t.createdAt; s.waitCount++; }
  }
  return s;
}

/** Two summaries of the same date added up (two "Start new day" resets in one day, or two counters). */
export function mergeDay(a: DaySummary, b: DaySummary): DaySummary {
  return {
    date: a.date, customers: a.customers + b.customers, served: a.served + b.served, noShows: a.noShows + b.noShows,
    waitSumMs: a.waitSumMs + b.waitSumMs, waitCount: a.waitCount + b.waitCount, hours: a.hours.map((h, i) => h + (b.hours[i] ?? 0)),
  };
}

/** Summaries from several counters (or saved + today) folded into one per date. */
export function mergeAll(list: DaySummary[]): Map<string, DaySummary> {
  const out = new Map<string, DaySummary>();
  for (const d of list) out.set(d.date, out.has(d.date) ? mergeDay(out.get(d.date)!, d) : { ...d, hours: [...d.hours] });
  return out;
}

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const weekday = (date: string): string => WEEKDAY[new Date(date + "T12:00:00Z").getUTCDay()]!;
const minutes = (ms: number, n: number): number | null => (n ? Math.max(0, Math.round(ms / n / 60_000)) : null);
export function hourLabel(h: number): string { return (h % 12 || 12) + (h < 12 ? "am" : "pm"); }

export interface Report {
  days: { date: string; weekday: string; customers: number; served: number; noShows: number; avgWaitMin: number | null }[];
  customers: number;
  perDay: number;
  avgWaitMin: number | null;
  noShows: number;
  noShowPct: number | null;
  busiest: { date: string; weekday: string; customers: number } | null;
  hours: number[];
  /** The busiest hours, e.g. ["2pm", "7pm"]; empty with no customers. */
  peaks: string[];
}

/** The last `span` days ending today (shop's time), every day listed even when it had no customers. */
export function buildReport(list: DaySummary[], { now, timeZone, span }: { now: number; timeZone: string; span: number }): Report {
  const byDate = mergeAll(list);
  const today = localDate(now, timeZone);
  const t0 = Date.parse(today + "T12:00:00Z");
  const dates = Array.from({ length: span }, (_, i) => new Date(t0 - (span - 1 - i) * 86_400_000).toISOString().slice(0, 10));
  const hours = new Array(24).fill(0) as number[];
  let customers = 0, noShows = 0, waitSum = 0, waitN = 0;
  const days = dates.map((date) => {
    const d = byDate.get(date);
    if (d) { customers += d.customers; noShows += d.noShows; waitSum += d.waitSumMs; waitN += d.waitCount; d.hours.forEach((h, i) => { hours[i]! += h; }); }
    return { date, weekday: weekday(date), customers: d?.customers ?? 0, served: d?.served ?? 0, noShows: d?.noShows ?? 0, avgWaitMin: d ? minutes(d.waitSumMs, d.waitCount) : null };
  });
  const top = days.reduce<Report["days"][number] | null>((best, d) => (d.customers && (!best || d.customers > best.customers) ? d : best), null);
  const max = Math.max(...hours);
  // Peak hours: up to two hours at 80% or more of the busiest one, not next to each other.
  const peaks: number[] = [];
  if (max > 0) for (const h of [...hours.keys()].sort((a, b) => hours[b]! - hours[a]!)) {
    if (hours[h]! < max * 0.8 || peaks.length === 2) break;
    if (!peaks.some((p) => Math.abs(p - h) <= 1)) peaks.push(h);
  }
  return {
    days, customers, perDay: Math.round(customers / span), avgWaitMin: minutes(waitSum, waitN), noShows,
    noShowPct: customers ? Math.round((noShows / customers) * 100) : null,
    busiest: top ? { date: top.date, weekday: top.weekday, customers: top.customers } : null,
    hours, peaks: peaks.sort((a, b) => a - b).map(hourLabel),
  };
}
