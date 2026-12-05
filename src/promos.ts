// A shop's promo posters: Free shows 1, Pro and Max up to 3 (limits.promos in src/plans.ts). Shown under the
// customer's ticket and on the TV display screen. Each promo is the full poster plus a small copy for the phone
// card, both in the LOGOS R2 bucket under promo/<workspace>/. After a downgrade every promo stays saved;
// customers and the TV see only the first ones the plan allows ("paused" on the owner page).

import { PROMO_LIST, listPhotos, photoKeyRe } from "./photo-list.ts";
import type { Photo } from "./photo-list.ts";
import { limitsFor } from "./plans.ts";
import type { Plan } from "./plans.ts";

/** The browser shrinks the poster to about 500 KB and the small copy to about 60 KB; the server allows a little more. */
export const PROMO_MAX_BYTES = 700 * 1024;
export const PROMO_THUMB_MAX_BYTES = 100 * 1024;
export const PROMO_KEY = photoKeyRe(PROMO_LIST);

export interface PublicPromo { url: string; thumbUrl: string; width: number; height: number }

/** What customers and the TV get: the first `limit` promos, in order, addresses and sizes only. */
export const publicPromos = (photos: readonly Photo[], limit: number): PublicPromo[] =>
  photos.slice(0, Math.max(0, limit)).map((p) => ({ url: "/" + p.key, thumbUrl: "/" + (p.thumbKey ?? p.key), width: p.width, height: p.height }));

const PLAN_NAMES: Record<Plan, string> = { free: "Free", pro: "Pro", max: "Max" };
/** The owner page's line after a downgrade, e.g. "2 promos are paused. Free shows up to 1." Empty when none are. */
export function pausedText(paused: number, plan: Plan, limit: number): string {
  if (paused <= 0) return "";
  return `${paused} ${paused === 1 ? "promo is" : "promos are"} paused. ${PLAN_NAMES[plan]} shows up to ${limit}.`;
}

/** The promos on a customer page or the TV. If they can't be read (e.g. migration 0012 not applied yet), the page still opens, with none. */
export async function promosForPage(db: D1Database, workspaceId: string, plan: Plan): Promise<PublicPromo[]> {
  try { return publicPromos(await listPhotos(db, PROMO_LIST, workspaceId), limitsFor(plan).promos); }
  catch (e) { console.error("promos: couldn't read the promos", e instanceof Error ? e.message : e); return []; }
}
