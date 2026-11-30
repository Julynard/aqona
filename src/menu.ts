// A shop's menu: up to 10 photos the owner uploads, shown to customers while they wait (every plan).
// The images are in the LOGOS R2 bucket under menu/<workspace>/, one "menu_photo" row each, in the order customers see.

import { LOGO_TYPES } from "./branding.ts";

export const MENU_MAX_PHOTOS = 10;
/** The browser shrinks photos to about 500 KB before upload; the server allows a little more. */
export const MENU_MAX_BYTES = 700 * 1024;
export const MENU_TYPES = LOGO_TYPES;

export const MENU_KEY = /^menu\/[A-Za-z0-9_-]{1,64}\/[a-f0-9]{24}\.(png|jpg|webp)$/;
export const newMenuKey = (workspaceId: string, ext: string): string => {
  const rnd = [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `menu/${workspaceId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64)}/${rnd}.${ext}`;
};
/** A photo's id: 12 hex (the delete address checks this shape). */
export const newMenuPhotoId = (): string => [...crypto.getRandomValues(new Uint8Array(6))].map((x) => x.toString(16).padStart(2, "0")).join("");
export const menuUrl = (key: string): string => "/" + key;
export const workspaceOfMenuKey = (key: string): string => key.split("/")[1] ?? "";

const isSize = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 4000;
/** What's wrong with a photo's width and height, or null. */
export const sizeProblem = (w: unknown, h: unknown): string | null => (isSize(w) && isSize(h) ? null : "Bad photo size.");

/** A new order must name exactly the shop's photos, each once. */
export function orderProblem(ids: unknown, current: readonly string[]): string | null {
  const bad = "The menu changed. Reload.";
  if (!Array.isArray(ids) || ids.length !== current.length || new Set(ids).size !== ids.length) return bad;
  const have = new Set(current);
  return ids.every((id) => typeof id === "string" && have.has(id)) ? null : bad;
}

export interface MenuPhoto { id: string; key: string; width: number; height: number }

/** What a customer page gets: addresses and sizes, in order. */
export const publicMenu = (photos: readonly MenuPhoto[]): { url: string; width: number; height: number }[] =>
  photos.map((p) => ({ url: menuUrl(p.key), width: p.width, height: p.height }));

export async function listMenu(db: D1Database, workspaceId: string): Promise<MenuPhoto[]> {
  return (await db.prepare('select id, key, width, height from "menu_photo" where workspace_id = ? order by position')
    .bind(workspaceId).all<MenuPhoto>()).results;
}

/** Adds a photo after the last one (after any gap too, so two photos never share a place). False when the shop already has 10 (checked in the same statement, so two uploads at once can't make 11). */
export async function addMenuPhoto(db: D1Database, workspaceId: string, p: MenuPhoto, now = Date.now()): Promise<boolean> {
  const r = await db.prepare(`insert into "menu_photo" (id, workspace_id, key, position, width, height, created_at)
    select ?, ?, ?, (select coalesce(max(position), -1) + 1 from "menu_photo" where workspace_id = ?), ?, ?, ?
    where (select count(*) from "menu_photo" where workspace_id = ?) < ${MENU_MAX_PHOTOS}`)
    .bind(p.id, workspaceId, p.key, workspaceId, p.width, p.height, now, workspaceId).run();
  return r.meta.changes === 1;
}

/** Saves the order customers see. `ids` must already pass orderProblem. */
export async function setMenuOrder(db: D1Database, workspaceId: string, ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  await db.batch(ids.map((id, i) => db.prepare('update "menu_photo" set position = ? where id = ? and workspace_id = ?').bind(i, id, workspaceId)));
}

/** Removes one of this shop's photos and closes the gap. Returns its R2 key, or null when it isn't this shop's. */
export async function removeMenuPhoto(db: D1Database, workspaceId: string, id: string): Promise<string | null> {
  const row = await db.prepare('select key, position from "menu_photo" where id = ? and workspace_id = ?').bind(id, workspaceId)
    .first<{ key: string; position: number }>();
  if (!row) return null;
  await db.batch([
    db.prepare('delete from "menu_photo" where id = ? and workspace_id = ?').bind(id, workspaceId),
    db.prepare('update "menu_photo" set position = position - 1 where workspace_id = ? and position > ?').bind(workspaceId, row.position),
  ]);
  return row.key;
}
