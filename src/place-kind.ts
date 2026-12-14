// What kind of place a workspace is (backlog D9; spec docs/superpowers/specs/2026-12-13-place-kind-design.md).
// It only changes words on the owner and staff pages ("your clinic"); customer pages never say it.
// Stored in the organization's metadata JSON ({"kind":"clinic"}), so no migration was needed.

export const PLACE_KINDS = Object.freeze(["shop", "clinic", "office", "government", "event", "other"] as const);
export type PlaceKind = (typeof PLACE_KINDS)[number];

/** What onboarding and Settings show. "Other" is picked by default in onboarding. */
export const KIND_LABELS: Readonly<Record<PlaceKind, string>> = Object.freeze({
  shop: "Shop or food", clinic: "Clinic", office: "Office", government: "Barangay or government", event: "Event", other: "Other",
});

const WORDS: Readonly<Record<PlaceKind, string>> = Object.freeze({
  shop: "shop", clinic: "clinic", office: "office", government: "office", event: "event", other: "place",
});

export const parseKind = (v: unknown): PlaceKind | null => (PLACE_KINDS as readonly unknown[]).includes(v) ? (v as PlaceKind) : null;

/** The word the owner and staff pages use. No kind (shops made before kinds existed) = "shop". */
export const placeWord = (kind: PlaceKind | null | undefined): string => (kind ? WORDS[kind] : "shop");

export function kindFromMetadata(metadata: string | null | undefined): PlaceKind | null {
  if (!metadata) return null;
  try {
    const v: unknown = JSON.parse(metadata);
    return v && typeof v === "object" && !Array.isArray(v) ? parseKind((v as Record<string, unknown>).kind) : null;
  } catch { return null; }
}

/** For a select over "organization" aliased `o`: the stored kind, or null (also when metadata isn't JSON). */
// Nested CASE so json_type never sees text that isn't JSON (it would raise an error).
const isObject = (col: string): string => `case when json_valid(${col}) then json_type(${col}) = 'object' else 0 end`;
export const KIND_SQL = `case when ${isObject("o.metadata")} then json_extract(o.metadata, '$.kind') end`;

/** Saves the kind, keeping any other metadata; metadata that isn't a JSON object is replaced. */
export async function setPlaceKind(db: D1Database, workspaceId: string, kind: PlaceKind): Promise<void> {
  await db.prepare(`update "organization" set metadata = json_set(case when ${isObject("metadata")} then metadata else '{}' end, '$.kind', ?) where id = ?`)
    .bind(kind, workspaceId).run();
}

/**
 * Which words customers see (ticket page, lock-screen alert): "food" ("Your order is ready.") for shops and places
 * set up before kinds existed, "general" ("It's your turn.") for every other kind.
 */
export type PlaceWords = "food" | "general";
export const wordsOfKind = (kind: PlaceKind | null | undefined): PlaceWords => (!kind || kind === "shop" ? "food" : "general");

/** Header the Worker sets (and drops when sent from outside), so the queue's lock-screen alert uses the right words. */
export const WORDS_HEADER = "X-Aqona-Words";
export const parseWordsHeader = (v: string | null): PlaceWords | null => (v === "food" || v === "general" ? v : null);
