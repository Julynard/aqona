// A shop's ordered list of photos stored in R2 (the LOGOS bucket), one D1 row each: the menu and the promos.
// Both lists work the same way; only the table, the key prefix, the limit and the "changed" message differ.
// Table names come only from the two specs below, never from input, so building SQL with them is safe.

export interface PhotoListSpec {
  table: "menu_photo" | "promo_photo";
  prefix: "menu" | "promo";
  /** The 409 message when a new order doesn't match the saved list. */
  changed: string;
}
export const MENU_LIST: PhotoListSpec = Object.freeze({ table: "menu_photo", prefix: "menu", changed: "The menu changed. Reload." });
export const PROMO_LIST: PhotoListSpec = Object.freeze({ table: "promo_photo", prefix: "promo", changed: "The promos changed. Reload." });

/** thumbKey: the small copy for the phone card (promos only; null for the menu). */
export interface Photo { id: string; key: string; width: number; height: number; thumbKey: string | null }

const hex = (bytes: number): string => [...crypto.getRandomValues(new Uint8Array(bytes))].map((x) => x.toString(16).padStart(2, "0")).join("");

export const photoKeyRe = (spec: PhotoListSpec): RegExp => new RegExp(`^${spec.prefix}\\/[A-Za-z0-9_-]{1,64}\\/[a-f0-9]{24}\\.(png|jpg|webp)$`);
export const newPhotoKey = (spec: PhotoListSpec, workspaceId: string, ext: string): string =>
  `${spec.prefix}/${workspaceId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64)}/${hex(12)}.${ext}`;
export const workspaceOfPhotoKey = (key: string): string => key.split("/")[1] ?? "";
/** A photo's id: 12 hex (the delete addresses check this shape). */
export const newPhotoId = (): string => hex(6);

const isSize = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 4000;
/** What's wrong with a photo's width and height, or null. */
export const sizeProblem = (w: unknown, h: unknown): string | null => (isSize(w) && isSize(h) ? null : "Bad photo size.");

/** A new order must name exactly the shop's photos, each once. */
export function orderProblem(spec: PhotoListSpec, ids: unknown, current: readonly string[]): string | null {
  if (!Array.isArray(ids) || ids.length !== current.length || new Set(ids).size !== ids.length) return spec.changed;
  const have = new Set(current);
  return ids.every((id) => typeof id === "string" && have.has(id)) ? null : spec.changed;
}

export async function listPhotos(db: D1Database, spec: PhotoListSpec, workspaceId: string): Promise<Photo[]> {
  const thumb = spec.table === "promo_photo" ? "thumb_key" : "null";
  return (await db.prepare(`select id, key, width, height, ${thumb} as thumbKey from "${spec.table}" where workspace_id = ? order by position`)
    .bind(workspaceId).all<Photo>()).results;
}

/** Adds a photo after the last one (after any gap too, so two photos never share a place). False when the shop
 * already has `limit` (checked in the same statement, so two uploads at once can't go over). */
export async function addPhoto(db: D1Database, spec: PhotoListSpec, workspaceId: string, p: Photo, limit: number, now = Date.now()): Promise<boolean> {
  const promo = spec.table === "promo_photo";
  const r = await db.prepare(`insert into "${spec.table}" (id, workspace_id, key, ${promo ? "thumb_key, " : ""}position, width, height, created_at)
    select ?, ?, ?, ${promo ? "?, " : ""}(select coalesce(max(position), -1) + 1 from "${spec.table}" where workspace_id = ?), ?, ?, ?
    where (select count(*) from "${spec.table}" where workspace_id = ?) < ?`)
    .bind(p.id, workspaceId, p.key, ...(promo ? [p.thumbKey ?? ""] : []), workspaceId, p.width, p.height, now, workspaceId, Math.max(0, Math.floor(limit))).run();
  return r.meta.changes === 1;
}

/** Saves the order customers see. `ids` must already pass orderProblem. */
export async function setPhotoOrder(db: D1Database, spec: PhotoListSpec, workspaceId: string, ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  await db.batch(ids.map((id, i) => db.prepare(`update "${spec.table}" set position = ? where id = ? and workspace_id = ?`).bind(i, id, workspaceId)));
}

/** Removes one of this shop's photos and closes the gap. Returns its R2 keys (the photo, then its small copy if
 * any), or null when it isn't this shop's. */
export async function removePhoto(db: D1Database, spec: PhotoListSpec, workspaceId: string, id: string): Promise<string[] | null> {
  const thumb = spec.table === "promo_photo" ? "thumb_key" : "null";
  const row = await db.prepare(`select key, ${thumb} as thumbKey, position from "${spec.table}" where id = ? and workspace_id = ?`).bind(id, workspaceId)
    .first<{ key: string; thumbKey: string | null; position: number }>();
  if (!row) return null;
  await db.batch([
    db.prepare(`delete from "${spec.table}" where id = ? and workspace_id = ?`).bind(id, workspaceId),
    db.prepare(`update "${spec.table}" set position = position - 1 where workspace_id = ? and position > ?`).bind(workspaceId, row.position),
  ]);
  return row.thumbKey ? [row.key, row.thumbKey] : [row.key];
}
