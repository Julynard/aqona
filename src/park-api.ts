// Food park calls of the dashboard (/api/app/park*): the park's owner makes and edits the list; a shop's owner joins
// with the invite link and can leave at any time. Every call checks who owns what. See src/park.ts.

import { queuesOf } from "./queues.ts";
import type { QueueRow } from "./queues.ts";
import { shopAccess } from "./periods.ts";
import { randomSuffix, uniqueSlug } from "./slug.ts";
import { PARK_MAX_STALLS, addStall, createPark, listedIn, parkByToken, parkOf, parkSlugTaken, removeStall, renewParkLink, setStallOrder, stallOrderProblem, stallsOf, updatePark } from "./park.ts";

const json = (obj: unknown, status = 200): Response => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const NEEDS_MAX = { error: "upgrade", message: "A food park comes with Max." };
const ADD_PROBLEM = { full: `A food park can list up to ${PARK_MAX_STALLS} stalls.`, listed: "That counter is already in a food park." } as const;

export async function handleParkApi(request: Request, env: Env, p: string, body: Record<string, unknown>, origin: string, ownerOf: (workspaceId: string) => Promise<boolean>): Promise<Response> {
  const db = env.DB;
  const get = request.method === "GET";
  const isMax = async (ws: string) => (await shopAccess(db, ws)).state.plan === "max";

  // A shop's owner accepts the invite for one counter of theirs, or takes it off the list again. Any plan.
  if (!get && (p === "/api/app/park/join" || p === "/api/app/park/leave")) {
    const queue = await db.prepare("select id, workspace_id from queue where id = ?").bind(text(body.queueId)).first<Pick<QueueRow, "id" | "workspace_id">>();
    if (!queue || !(await ownerOf(queue.workspace_id))) return json({ error: "Only the owner can do this." }, 403);
    if (p.endsWith("/leave")) return (await removeStall(db, queue.id)) ? json({ ok: true }) : json({ error: "That counter isn't in a food park." }, 404);
    const park = await parkByToken(db, text(body.token));
    if (!park) return json({ error: "This link no longer works. Ask the food park for a new one." }, 404);
    if (!(await isMax(park.workspaceId))) return json({ error: "This food park isn't open right now." }, 409);
    const r = await addStall(db, park.id, queue.id);
    return r === "ok" ? json({ ok: true, park: park.name }) : json({ error: ADD_PROBLEM[r] }, 409);
  }

  const ws = get ? new URL(request.url).searchParams.get("workspaceId") ?? "" : text(body.workspaceId);
  if (!(await ownerOf(ws))) return json({ error: "Only the owner can manage the food park." }, 403);
  const park = await parkOf(db, ws);

  if (p === "/api/app/park" && get) {
    const [max, mine, listed, stalls] = await Promise.all([isMax(ws), queuesOf(db, ws), listedIn(db, ws), park ? stallsOf(db, park.id, true) : []]);
    return json({
      max, limit: PARK_MAX_STALLS,
      // Only what the list itself shows: names. Nothing about a stall's queue, staff or customers.
      park: park && { name: park.name, language: park.language, url: `${origin}/p/${park.slug}`, inviteLink: `${origin}/park-invite/${park.token}`, stalls: stalls.map((s) => ({ id: s.queueId, name: s.counter, shop: s.shop })) },
      mine: mine.map((q) => ({ id: q.id, name: q.name, park: listed.get(q.id) ?? null })),
    });
  }

  if (p === "/api/app/park" && !get) {
    const name = text(body.name).slice(0, 60);
    if (!name) return json({ error: "Type the food park's name." }, 400);
    const language = body.language === "fil" ? "fil" : "en";
    if (!(await isMax(ws))) return json(NEEDS_MAX, 402);
    if (park) { await updatePark(db, park.id, name, language); return json({ ok: true }); }
    const slug = await uniqueSlug(name, (s) => parkSlugTaken(db, s), randomSuffix);
    return (await createPark(db, { workspaceId: ws, slug, name, language })) ? json({ ok: true }) : json({ error: "Your food park just changed. Reload and try again." }, 409);
  }

  if (get) return json({ error: "not found" }, 404);
  if (!park) return json({ error: "Make your food park first." }, 404);
  // After Max ends the list can still be read and stalls removed; the rest waits for Max.
  if (p === "/api/app/park/remove") return (await removeStall(db, text(body.queueId), park.id)) ? json({ ok: true }) : json({ error: "That stall isn't on the list any more." }, 404);
  if (!(await isMax(ws))) return json(NEEDS_MAX, 402);
  if (p === "/api/app/park/invite") return json({ inviteLink: `${origin}/park-invite/${await renewParkLink(db, park.id)}` });
  if (p === "/api/app/park/add") {
    const id = text(body.queueId);
    if (!(await queuesOf(db, ws)).some((q) => q.id === id)) return json({ error: "No such counter." }, 400);
    const r = await addStall(db, park.id, id);
    return r === "ok" ? json({ ok: true }) : json({ error: ADD_PROBLEM[r] }, 409);
  }
  if (p === "/api/app/park/order") {
    const problem = stallOrderProblem(body.ids, (await stallsOf(db, park.id, true)).map((s) => s.queueId));
    if (problem) return json({ error: problem }, 409);
    await setStallOrder(db, park.id, body.ids as string[]);
    return json({ ok: true });
  }
  return json({ error: "not found" }, 404);
}
