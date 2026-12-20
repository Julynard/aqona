// One QR for a whole place (D8 part 2b): /q/<any counter>/pick lists every counter of the same place, so a customer
// picks the service (Cedula, Clearance, Business Permit…) and takes a number in that counter's own line.

import type { QueueRow } from "./queues.ts";

export interface CounterInfo { queueName: string; waiting: number; waitMin: number | null }
export interface PickCounter { href: string; name: string; waiting: number; waitMin: number | null; paused: boolean }

/**
 * What a counter is called on the list: the part of its customer name after "Place · " (e.g. "Cedula"), else its
 * whole customer name, else its dashboard name. Counters whose queue didn't answer (deleted a moment ago) are left out.
 */
export function counterName(info: CounterInfo, row: QueueRow): string {
  const parts = (info.queueName || "").split(" · ").map((x) => x.trim()).filter(Boolean);
  return parts.length > 1 ? parts.slice(1).join(" · ") : parts[0] || row.name;
}

/** The list, in the owner's order (oldest counter first). */
export function pickList(rows: readonly QueueRow[], infos: readonly (CounterInfo | null)[], paused: ReadonlySet<string>): PickCounter[] {
  const out: PickCounter[] = [];
  rows.forEach((row, i) => {
    const info = infos[i];
    if (!info) return;
    out.push({ href: `/q/${row.slug}`, name: counterName(info, row), waiting: info.waiting, waitMin: info.waitMin, paused: paused.has(row.id) });
  });
  return out;
}
