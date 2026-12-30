// What customer pages need about a shop (plan, look, menu, promos), kept for a short while in this Worker instance,
// so a busy shop's customers don't each cost the shared D1 database several queries.
//   - Only public routes read through it. Staff and owner routes always read D1, so a role or seat is never out of date.
//   - Any owner, admin or billing write empties it here (forgetShops); other instances catch up within SHOP_CACHE_MS.
//   - Only plain values are kept, never promises: a Worker must not wait on another request's database call.
//   - If D1 can't answer, a value up to STALE_MS old is used, so a database hiccup doesn't stop customers.

import { accessFrom, shopRows } from "./periods.ts";
import type { ShopAccess, ShopRows } from "./periods.ts";
import { brandingOf } from "./branding.ts";
import type { Branding } from "./branding.ts";
import { listMenu } from "./menu.ts";
import type { MenuPhoto } from "./menu.ts";
import { PROMO_LIST, listPhotos } from "./photo-list.ts";
import type { Photo } from "./photo-list.ts";
import { shopsOff } from "./moderation.ts";
import type { ParkPage } from "./park.ts";
import type { CounterInfo } from "./pick.ts";
import type { QueueRow } from "./queues.ts";

export const SHOP_CACHE_MS = 30_000;
export const STALE_MS = 10 * 60_000;
const MAX_ENTRIES = 1000; // a Worker instance has 128 MB; past this the oldest entries make room

/** A small time-limited cache. Failed loads are never kept. */
export class BriefCache<T> {
  #map = new Map<string, { value: T; at: number }>();
  #cleared = 0; // counts clear() calls, so a read that started before a write can't put the old value back
  readonly ttl: number;
  readonly stale: number;
  readonly max: number;
  constructor(ttl = SHOP_CACHE_MS, stale = STALE_MS, max = MAX_ENTRIES) { this.ttl = ttl; this.stale = stale; this.max = max; }

  async get(key: string, load: () => Promise<T>, now = Date.now()): Promise<T> {
    const hit = this.#map.get(key);
    if (hit && now - hit.at < this.ttl) return hit.value;
    const before = this.#cleared;
    let value: T;
    try { value = await load(); }
    catch (e) {
      if (!hit || now - hit.at >= this.stale) throw e;
      console.error("shop cache: D1 didn't answer, using the last known value", e instanceof Error ? e.message : e);
      return hit.value;
    }
    if (before === this.#cleared) {
      this.#map.delete(key); // so a refreshed entry counts as the newest
      this.#map.set(key, { value, at: now });
      if (this.#map.size > this.max) this.#map.delete(this.#map.keys().next().value!);
    }
    return value;
  }
  clear(): void { this.#map.clear(); this.#cleared++; }
  get size(): number { return this.#map.size; }
}

const rows = new BriefCache<ShopRows>();
const looks = new BriefCache<Branding>();
const menus = new BriefCache<MenuPhoto[]>();
const promos = new BriefCache<Photo[]>();
const offs = new BriefCache<boolean>();
/** Food-park pages by address (src/park.ts). */
export const parkPages = new BriefCache<ParkPage | null>();

/** One place's counters with their lines (/q/<slug>/pick), by workspace. Shorter than the rest: it shows how many wait. */
export interface PlaceCounters { name: string; rows: QueueRow[]; infos: ((CounterInfo & { language?: string }) | null)[] }
export const placeCounters = new BriefCache<PlaceCounters>(10_000);

/** The shop's plan and limits for a customer page. The rows may be 30 s old; the plan is worked out for `now`. */
export const cachedAccess = async (db: D1Database, workspaceId: string, now = Date.now()): Promise<ShopAccess> =>
  accessFrom(await rows.get(workspaceId, () => shopRows(db, workspaceId), now), now);
export const cachedBranding = (db: D1Database, workspaceId: string): Promise<Branding> => looks.get(workspaceId, () => brandingOf(db, workspaceId));
export const cachedMenu = (db: D1Database, workspaceId: string): Promise<MenuPhoto[]> => menus.get(workspaceId, () => listMenu(db, workspaceId));
export const cachedPromos = (db: D1Database, workspaceId: string): Promise<Photo[]> => promos.get(workspaceId, () => listPhotos(db, PROMO_LIST, workspaceId));
/** Whether Aqona turned the shop off (menu and promo picture addresses). */
export const cachedOff = (db: D1Database, workspaceId: string): Promise<boolean> => offs.get(workspaceId, async () => (await shopsOff(db, [workspaceId])).size > 0);

/** After any owner, admin or billing write: customer pages from this instance read D1 again. */
export function forgetShops(): void { for (const c of [rows, looks, menus, promos, offs, parkPages, placeCounters]) c.clear(); }
