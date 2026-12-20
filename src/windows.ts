// Serving windows (spec docs/superpowers/specs/2026-12-14-serving-windows-design.md): one counter (one QR, one line)
// served from several named windows ("Window 2", "Room 3", "Pickup"). Notify calls a ticket to the staff device's
// window. Free has 1 window per counter (nothing changes), Pro up to 5, Max up to 10 (src/plans.ts).

import { MAX_LIMITS, PRO_LIMITS } from "./plans.ts";

export interface ServingWindow { id: string; name: string }

export const WINDOW_NAME_MAX = 30;
/** Never more than this, whatever the plan (Max's limit). */
const WINDOWS_MAX = 10;
/** Set by the Worker on queue requests: the shop's plan limit of windows per counter. Never trusted from outside. */
export const WINDOWS_HEADER = "X-Aqona-Windows";

/** The plan that gives a counter more than `limit` windows; null at Max's limit (the most there is). */
export function nextWindowsPlan(limit: number): "pro" | "max" | null {
  return limit < PRO_LIMITS.windows ? "pro" : limit < MAX_LIMITS.windows ? "max" : null;
}

/** The windows staff may call to: the first `limit` (at least 1), in the owner's order. The rest are paused. */
export function activeWindows(all: readonly ServingWindow[], limit: number): ServingWindow[] {
  return all.slice(0, Math.max(1, limit));
}

/**
 * Check the owner's whole list (in display order). Known ids stay; new entries get `newId()`. Growing past the plan's
 * limit is refused (`upgrade`), but a list already over it after a downgrade can still be renamed, reordered or shortened.
 */
export function cleanWindows(
  input: unknown, prev: readonly ServingWindow[], limit: number, newId: () => string,
): { ok: true; windows: ServingWindow[] } | { ok: false; error: string; upgrade?: true } {
  if (!Array.isArray(input)) return { ok: false, error: "windows must be a list" };
  if (input.length > limit && input.length > prev.length) {
    return { ok: false, error: `Your plan has ${limit} window${limit === 1 ? "" : "s"} per counter.`, upgrade: true };
  }
  if (input.length > WINDOWS_MAX) return { ok: false, error: `A counter can have up to ${WINDOWS_MAX} windows.` };
  const known = new Set(prev.map((w) => w.id));
  const seen = new Set<string>();
  const out: ServingWindow[] = [];
  for (const item of input) {
    const raw = item && typeof item === "object" ? (item as { id?: unknown; name?: unknown }) : {};
    if (typeof raw.name !== "string") return { ok: false, error: "Each window needs a name." };
    const name = raw.name.trim();
    if (!name) return { ok: false, error: "Each window needs a name." };
    if ([...name].length > WINDOW_NAME_MAX) return { ok: false, error: `Window names can be up to ${WINDOW_NAME_MAX} characters.` };
    const key = name.toLowerCase();
    if (seen.has(key)) return { ok: false, error: `Two windows are called "${name}". Give each its own name.` };
    seen.add(key);
    const id = typeof raw.id === "string" && known.has(raw.id) && !out.some((w) => w.id === raw.id) ? raw.id : newId();
    out.push({ id, name });
  }
  return { ok: true, windows: out };
}

/** The Worker's limit header: a whole number from 1 to 100, else null (keep the saved one). */
export function parseLimitHeader(v: string | null): number | null {
  if (v == null || !/^\d{1,3}$/.test(v)) return null;
  const n = Number(v);
  return n >= 1 && n <= 100 ? n : null;
}
