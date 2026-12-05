// A shop's menu: up to 5 photos the owner uploads, shown to customers while they wait (every plan).
// The images are in the LOGOS R2 bucket under menu/<workspace>/, one "menu_photo" row each, in the order customers see.
// Storage is shared with the promos: src/photo-list.ts.

import { LOGO_TYPES } from "./branding.ts";
import * as list from "./photo-list.ts";
import { MENU_LIST } from "./photo-list.ts";

export const MENU_MAX_PHOTOS = 5; // was 10 until 2026-12-06 (owner)
/** The browser shrinks photos to about 500 KB before upload; the server allows a little more. */
export const MENU_MAX_BYTES = 700 * 1024;
export const MENU_TYPES = LOGO_TYPES;

export const MENU_KEY = list.photoKeyRe(MENU_LIST);
export const newMenuKey = (workspaceId: string, ext: string): string => list.newPhotoKey(MENU_LIST, workspaceId, ext);
/** A photo's id: 12 hex (the delete address checks this shape). */
export const newMenuPhotoId = list.newPhotoId;
export const menuUrl = (key: string): string => "/" + key;
export const workspaceOfMenuKey = list.workspaceOfPhotoKey;
export const sizeProblem = list.sizeProblem;
/** A new order must name exactly the shop's photos, each once. */
export const orderProblem = (ids: unknown, current: readonly string[]): string | null => list.orderProblem(MENU_LIST, ids, current);

export interface MenuPhoto { id: string; key: string; width: number; height: number }

/** What a customer page gets: addresses and sizes, in order. */
export const publicMenu = (photos: readonly MenuPhoto[]): { url: string; width: number; height: number }[] =>
  photos.map((p) => ({ url: menuUrl(p.key), width: p.width, height: p.height }));

export async function listMenu(db: D1Database, workspaceId: string): Promise<MenuPhoto[]> {
  return (await list.listPhotos(db, MENU_LIST, workspaceId)).map(({ id, key, width, height }) => ({ id, key, width, height }));
}

/** Adds a photo last. False when the shop already has 5 (checked in the same statement, so two uploads at once can't make 6). */
export const addMenuPhoto = (db: D1Database, workspaceId: string, p: MenuPhoto, now = Date.now()): Promise<boolean> =>
  list.addPhoto(db, MENU_LIST, workspaceId, { ...p, thumbKey: null }, MENU_MAX_PHOTOS, now);

/** Saves the order customers see. `ids` must already pass orderProblem. */
export const setMenuOrder = (db: D1Database, workspaceId: string, ids: readonly string[]): Promise<void> =>
  list.setPhotoOrder(db, MENU_LIST, workspaceId, ids);

/** Removes one of this shop's photos and closes the gap. Returns its R2 key, or null when it isn't this shop's. */
export async function removeMenuPhoto(db: D1Database, workspaceId: string, id: string): Promise<string | null> {
  return (await list.removePhoto(db, MENU_LIST, workspaceId, id))?.[0] ?? null;
}
