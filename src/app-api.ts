// The owner's dashboard API (/api/app/*): first-time set-up, queues, and deleting a queue or the whole account.
// Every call needs a signed-in person.

import type { Auth, SessionInfo } from "./auth.ts";
import { uniqueSlug, randomSuffix } from "./slug.ts";
import { deleteQueueRow, makeQueue, forgetSlug, memberRole, queuesOf, roleIn, slugTaken } from "./queues.ts";
import { acceptProblem, seatsForAccept, addMember, createInvite, homeCountersOf, inviteById, inviteKey, inviteProblem, invitesForEmail, invitesOf, membersOf, moveInviteHome, normEmail, removeMember, seatsLeft, setHomeCounter, setInviteStatus } from "./team.ts";
import { allows, isSuperadmin } from "./access.ts";
import { shopAccess } from "./periods.ts";
import { planBanner, planChip, staffPaused } from "./over-limit.ts";
import { currentSubscription, renewalOf } from "./billing/rules.ts";
import { setSubscription, subscriptionsOf } from "./billing/store.ts";
import { handleParkApi } from "./park-api.ts";
import { shopsOff } from "./moderation.ts";
import { providerApi } from "./billing/providers.ts";
import { providerFor } from "./billing-api.ts";
import type { Role } from "./access.ts";
import type { QueueRow } from "./queues.ts";
import { buildReport, localDate } from "./reports.ts";
import { toCsv, toRows } from "./activity.ts";
import type { LogEvent } from "./activity.ts";
import { onboardingWifi } from "./queue-core.ts";
import { KIND_SQL, parseKind, placeWord, setPlaceKind } from "./place-kind.ts";
import type { WifiSettings } from "./queue-core.ts";
import type { DaySummary } from "./reports.ts";
import { MENU_MAX_BYTES, MENU_MAX_PHOTOS, MENU_TYPES, addMenuPhoto, listMenu, menuUrl, newMenuKey, newMenuPhotoId, orderProblem, removeMenuPhoto, setMenuOrder, sizeProblem } from "./menu.ts";
import { PROMO_LIST, addPhoto, listPhotos, newPhotoId, newPhotoKey, orderProblem as listOrderProblem, removePhoto, setPhotoOrder } from "./photo-list.ts";
import { PROMO_MAX_BYTES, PROMO_THUMB_MAX_BYTES, pausedText } from "./promos.ts";
import { ACCENTS, PAPERS, LOGO_MAX_BYTES, LOGO_TYPES, accentProblem, brandingFor, isPaid, logoUrl, newLogoKey, normHex, paperProblem, saveBranding } from "./branding.ts";

const NAME_MAX = 60;
const json = (obj: unknown, status = 200): Response => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
const cleanName = (v: unknown): string => (typeof v === "string" ? v.trim().slice(0, NAME_MAX) : "");

// The organization plugin's server call (its types don't survive the shared options type in auth.ts).
type CreateOrganization = (args: { body: { name: string; slug: string }; headers: Headers }) => Promise<{ id: string } | null>;

interface WorkspaceRow { id: string; name: string; role: string; kind: string | null }

async function workspacesOf(db: D1Database, userId: string): Promise<WorkspaceRow[]> {
  const r = await db.prepare(
    `select o.id, o.name, m.role, ${KIND_SQL} as kind from "member" m join "organization" o on o.id = m."organizationId" where m."userId" = ? order by m."createdAt"`,
  ).bind(userId).all<WorkspaceRow>();
  return r.results;
}

/** A person's own place: one per person, because "organization".slug is unique. Never shown. */
const ownPlaceSlug = (userId: string): string => `ws-u-${userId}`;
/** A place whose set-up stopped before its owner was added (it has no members) would keep its slug and lock the person out. */
async function dropUnfinishedPlace(db: D1Database, slug: string, now = Date.now()): Promise<void> {
  await db.prepare('delete from "organization" where slug = ? and "createdAt" < ? and not exists (select 1 from "member" where "organizationId" = "organization".id)')
    .bind(slug, new Date(now - 60_000).toISOString()).run();
}

const stubFor = (env: Env, q: QueueRow) => env.QUEUE.get(env.QUEUE.idFromName(q.id));
const queueCall = (env: Env, q: QueueRow, path: string, body: unknown) =>
  stubFor(env, q).fetch(new Request("https://queue" + path, { method: "POST", body: JSON.stringify(body ?? {}) }));

/**
 * A new counter, set up and ready; null when its queue couldn't be set up (the counter is removed again, see makeQueue).
 * "full" when the place already has `limit` counters.
 * `wifi`: free Wi-Fi typed during onboarding, already checked with onboardingWifi.
 */
async function newQueue(env: Env, workspaceId: string, name: string, wifi: WifiSettings | null = null, limit = Infinity): Promise<QueueRow | "full" | null> {
  const slug = await uniqueSlug(name, (s) => slugTaken(env.DB, s), randomSuffix);
  return makeQueue(env.DB, workspaceId, name, slug, (row) => queueCall(env, row, "/internal/init", { base: `/q/${slug}`, queueName: name, ...(wifi ? { wifi } : {}) }), Date.now(), limit);
}
const SETUP_FAILED = "We couldn't set up the counter. Please try again.";

/** Wipe a queue's live data (tickets, connections, alarm), then its row. */
export async function deleteQueue(env: Env, q: QueueRow): Promise<void> {
  await queueCall(env, q, "/internal/wipe", {});
  await deleteQueueRow(env.DB, q);
}

export async function handleAppApi(request: Request, env: Env, auth: Auth, session: SessionInfo | null): Promise<Response> {
  if (!session) return json({ error: "log in first" }, 401);
  const p = new URL(request.url).pathname;
  const userId = session.user.id;

  // Logo upload: the body is the image itself, so it's handled before the JSON body is read.
  if (p === "/api/app/branding/logo" && request.method === "PUT") {
    const workspaceId = new URL(request.url).searchParams.get("workspaceId") ?? "";
    if (!workspaceId || !allows("owner", await roleIn(env, session.user, workspaceId))) return json({ error: "Only the owner can change the branding." }, 403);
    const { plan, branding } = await brandingFor(env.DB, workspaceId);
    if (!isPaid(plan)) return json({ error: "upgrade", message: "Branding comes with Pro." }, 402);
    const type = (request.headers.get("Content-Type") ?? "").split(";")[0]!.trim().toLowerCase();
    const ext = LOGO_TYPES[type];
    if (!ext) return json({ error: "Use a PNG, JPG or WebP image." }, 415);
    const bytes = await request.arrayBuffer();
    if (!bytes.byteLength) return json({ error: "That file is empty." }, 400);
    if (bytes.byteLength > LOGO_MAX_BYTES) return json({ error: "That logo is too big. Use an image under 512 KB." }, 413);
    const key = newLogoKey(workspaceId, ext);
    await env.LOGOS.put(key, bytes, { httpMetadata: { contentType: type } });
    if (branding.logoKey) await env.LOGOS.delete(branding.logoKey);
    await saveBranding(env.DB, workspaceId, { ...branding, logoKey: key });
    return json({ ok: true, logo: logoUrl(key) });
  }
  // Menu photo upload (every plan): the body is the image, already shrunk by the owner's browser.
  if (p === "/api/app/menu/photo" && request.method === "PUT") {
    const q = new URL(request.url).searchParams;
    const workspaceId = q.get("workspaceId") ?? "";
    if (!workspaceId || !allows("owner", await roleIn(env, session.user, workspaceId))) return json({ error: "Only the owner can change the menu." }, 403);
    const type = (request.headers.get("Content-Type") ?? "").split(";")[0]!.trim().toLowerCase();
    const ext = MENU_TYPES[type];
    if (!ext) return json({ error: "Use a PNG, JPG or WebP photo." }, 415);
    const width = Number(q.get("w")), height = Number(q.get("h"));
    if (sizeProblem(width, height)) return json({ error: sizeProblem(width, height) }, 400);
    const bytes = await request.arrayBuffer();
    if (!bytes.byteLength) return json({ error: "That file is empty." }, 400);
    if (bytes.byteLength > MENU_MAX_BYTES) return json({ error: "That photo is too big." }, 413);
    const key = newMenuKey(workspaceId, ext);
    await env.LOGOS.put(key, bytes, { httpMetadata: { contentType: type } });
    const photo = { id: newMenuPhotoId(), key, width, height };
    if (!(await addMenuPhoto(env.DB, workspaceId, photo))) {
      await env.LOGOS.delete(key);
      return json({ error: `Up to ${MENU_MAX_PHOTOS} photos.` }, 409);
    }
    return json({ ok: true, photo: { id: photo.id, url: menuUrl(key), width, height } });
  }
  // Promo upload (Free 1, Pro and Max up to 3): a form with the poster ("full") and its small copy ("thumb"),
  // both already shrunk by the owner's browser.
  if (p === "/api/app/promos/photo" && request.method === "PUT") {
    const q = new URL(request.url).searchParams;
    const workspaceId = q.get("workspaceId") ?? "";
    if (!workspaceId || !allows("owner", await roleIn(env, session.user, workspaceId))) return json({ error: "Only the owner can change the promos." }, 403);
    let form: FormData;
    try { form = await request.formData(); } catch { return json({ error: "Send the poster and its small copy." }, 400); }
    const full = form.get("full"), thumb = form.get("thumb");
    if (!(full instanceof File) || !(thumb instanceof File)) return json({ error: "Send the poster and its small copy." }, 400);
    const fullType = full.type.split(";")[0]!.trim().toLowerCase(), thumbType = thumb.type.split(";")[0]!.trim().toLowerCase();
    const fullExt = MENU_TYPES[fullType], thumbExt = MENU_TYPES[thumbType];
    if (!fullExt || !thumbExt) return json({ error: "Use a PNG, JPG or WebP photo." }, 415);
    if (!full.size || !thumb.size) return json({ error: "That file is empty." }, 400);
    if (full.size > PROMO_MAX_BYTES || thumb.size > PROMO_THUMB_MAX_BYTES) return json({ error: "That photo is too big." }, 413);
    const width = Number(q.get("w")), height = Number(q.get("h"));
    if (sizeProblem(width, height)) return json({ error: sizeProblem(width, height) }, 400);
    const { state, limits } = await shopAccess(env.DB, workspaceId);
    const full409 = () => json({ error: `Your plan shows up to ${limits.promos} ${limits.promos === 1 ? "promo" : "promos"}.` + (state.plan === "free" ? " Pro shows up to 3." : "") }, 409);
    if ((await listPhotos(env.DB, PROMO_LIST, workspaceId)).length >= limits.promos) return full409();
    const key = newPhotoKey(PROMO_LIST, workspaceId, fullExt), thumbKey = newPhotoKey(PROMO_LIST, workspaceId, thumbExt);
    await env.LOGOS.put(key, await full.arrayBuffer(), { httpMetadata: { contentType: fullType } });
    await env.LOGOS.put(thumbKey, await thumb.arrayBuffer(), { httpMetadata: { contentType: thumbType } });
    const photo = { id: newPhotoId(), key, thumbKey, width, height };
    if (!(await addPhoto(env.DB, PROMO_LIST, workspaceId, photo, limits.promos))) {
      await env.LOGOS.delete([key, thumbKey]);
      return full409();
    }
    return json({ ok: true, photo: { id: photo.id, url: "/" + key, thumbUrl: "/" + thumbKey, width, height } });
  }
  // Body is optional (GET, DELETE of a queue); when present it must be a JSON object.
  const text = request.method === "GET" ? "" : (await request.text()).slice(0, 10_000);
  let body: Record<string, unknown> | null = {};
  if (text) { try { const v: unknown = JSON.parse(text); body = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null; } catch { body = null; } }
  if (!body) return json({ error: "bad request" }, 400);
  let m: RegExpMatchArray | null;

  // ---------- promos (owner only; how many show depends on the plan) ----------
  const promoOwner = async (workspaceId: unknown): Promise<string | null> =>
    typeof workspaceId === "string" && workspaceId && allows("owner", await roleIn(env, session.user, workspaceId)) ? workspaceId : null;
  if (p === "/api/app/promos" && request.method === "GET") {
    const ws = await promoOwner(new URL(request.url).searchParams.get("workspaceId"));
    if (!ws) return json({ error: "Only the owner can change the promos." }, 403);
    const [photos, { state, limits }] = await Promise.all([listPhotos(env.DB, PROMO_LIST, ws), shopAccess(env.DB, ws)]);
    return json({
      photos: photos.map((x) => ({ id: x.id, url: "/" + x.key, thumbUrl: "/" + (x.thumbKey ?? x.key), width: x.width, height: x.height })),
      limit: limits.promos, plan: state.plan, paused: pausedText(photos.length - limits.promos, state.plan, limits.promos),
    });
  }
  if (p === "/api/app/promos/order" && request.method === "PUT") {
    const ws = await promoOwner(body.workspaceId);
    if (!ws) return json({ error: "Only the owner can change the promos." }, 403);
    const current = (await listPhotos(env.DB, PROMO_LIST, ws)).map((x) => x.id);
    const problem = listOrderProblem(PROMO_LIST, body.ids, current);
    if (problem) return json({ error: problem }, 409);
    await setPhotoOrder(env.DB, PROMO_LIST, ws, body.ids as string[]);
    return json({ ok: true });
  }
  if ((m = p.match(/^\/api\/app\/promos\/photo\/([a-f0-9]{12})$/)) && request.method === "DELETE") {
    const ws = await promoOwner(new URL(request.url).searchParams.get("workspaceId"));
    if (!ws) return json({ error: "Only the owner can change the promos." }, 403);
    const keys = await removePhoto(env.DB, PROMO_LIST, ws, m[1]!);
    if (!keys) return json({ error: "That promo isn't on this shop." }, 404);
    await env.LOGOS.delete(keys);
    return json({ ok: true });
  }

  // ---------- menu photos (owner only, every plan) ----------
  const menuOwner = async (workspaceId: unknown): Promise<string | null> =>
    typeof workspaceId === "string" && workspaceId && allows("owner", await roleIn(env, session.user, workspaceId)) ? workspaceId : null;
  if (p === "/api/app/menu" && request.method === "GET") {
    const ws = await menuOwner(new URL(request.url).searchParams.get("workspaceId"));
    if (!ws) return json({ error: "Only the owner can change the menu." }, 403);
    const photos = await listMenu(env.DB, ws);
    return json({ photos: photos.map((x) => ({ id: x.id, url: menuUrl(x.key), width: x.width, height: x.height })) });
  }
  if (p === "/api/app/menu/order" && request.method === "PUT") {
    const ws = await menuOwner(body.workspaceId);
    if (!ws) return json({ error: "Only the owner can change the menu." }, 403);
    const current = (await listMenu(env.DB, ws)).map((x) => x.id);
    const problem = orderProblem(body.ids, current);
    if (problem) return json({ error: problem }, 409);
    await setMenuOrder(env.DB, ws, body.ids as string[]);
    return json({ ok: true });
  }
  if ((m = p.match(/^\/api\/app\/menu\/photo\/([a-f0-9]{12})$/)) && request.method === "DELETE") {
    const ws = await menuOwner(new URL(request.url).searchParams.get("workspaceId"));
    if (!ws) return json({ error: "Only the owner can change the menu." }, 403);
    const key = await removeMenuPhoto(env.DB, ws, m[1]!);
    if (!key) return json({ error: "That photo isn't on this menu." }, 404);
    await env.LOGOS.delete(key);
    return json({ ok: true });
  }

  if (p === "/api/app/me" && request.method === "GET") {
    const mine = await workspacesOf(env.DB, userId);
    const off = await shopsOff(env.DB, mine.map((w) => w.id));
    const workspaces = await Promise.all(mine.map(async (w) => {
      // The plan comes from the shop's paid periods; counters and staff over its limits are paused.
      const a = await shopAccess(env.DB, w.id);
      const queues = (await queuesOf(env.DB, w.id)).map((q) => ({ id: q.id, slug: q.slug, name: q.name, paused: a.paused.has(q.id) }));
      // The counter this person opens to (staff in shops with several counters); null = the first one.
      const home = (await homeCountersOf(env.DB, w.id)).get(userId) ?? null;
      const { plan, status, endsAt, graceEndsAt, renewSoon, comp } = a.state;
      const owner = w.role === "owner";
      // Auto-renew (owners only; staff never see billing).
      const renew = owner ? renewalOf(currentSubscription(await subscriptionsOf(env.DB, w.id), Date.now())) : undefined;
      // What kind of place (D9): only changes words on the owner and staff pages. No kind = an older shop.
      const kind = parseKind(w.kind) ?? "shop";
      return {
        id: w.id, name: w.name, role: w.role, kind, word: placeWord(kind), plan, limits: a.limits, queues, home: queues.some((q) => q.id === home) ? home : null,
        billing: { status, endsAt, graceEndsAt, renewSoon, comp, ...(renew ?? {}) }, chip: planChip(a.state, renew),
        banner: owner ? planBanner(a.state, a.paused.size, renew) : null,
        canPay: owner && !!providerFor(env, request, session.user.email),
        accessPaused: staffPaused(w.role as Role, userId, a.overLimit),
        // Aqona turned this shop off (abuse protection): its queue pages are unavailable to everyone.
        blocked: off.has(w.id),
      };
    }));
    // Invites waiting for this email, so invited staff join a shop instead of making their own.
    const invites = (await invitesForEmail(env.DB, session.user.email, Date.now()))
      .filter((i) => !workspaces.some((w) => w.id === i.organizationId)).map((i) => ({ id: i.id, shop: i.shop }));
    return json({ user: { name: session.user.name, email: session.user.email }, superadmin: isSuperadmin(session.user.email, env.SUPERADMIN_EMAILS), workspaces, invites });
  }

  if (p === "/api/app/onboard" && request.method === "POST") {
    const businessName = cleanName(body.businessName);
    if (!businessName) return json({ error: "Please enter your business or queue name." }, 400);
    const kind = body.kind === undefined ? "other" : parseKind(body.kind);
    if (!kind) return json({ error: "Pick what kind of place it is." }, 400);
    if ((await workspacesOf(env.DB, userId)).some((w) => w.role === "owner")) return json({ error: "You already have a workspace." }, 409);
    // Optional free Wi-Fi from the "Your shop" step: refused before anything is created.
    const wifi = onboardingWifi(body.wifi);
    if (!wifi.ok) return json({ error: wifi.error }, 400);
    const createOrganization = (auth.api as unknown as { createOrganization: CreateOrganization }).createOrganization;
    // The place's internal slug comes from the person and is unique in D1, so sending the form twice at once makes one
    // place, not two.
    const slug = ownPlaceSlug(userId);
    await dropUnfinishedPlace(env.DB, slug);
    let org: { id: string } | null;
    try { org = await createOrganization({ body: { name: businessName, slug }, headers: request.headers }); }
    catch (e) {
      if (await env.DB.prepare('select 1 as x from "organization" where slug = ?').bind(slug).first()) return json({ error: "You already have a workspace." }, 409);
      throw e;
    }
    if (!org) return json({ error: "Could not create the workspace." }, 500);
    await setPlaceKind(env.DB, org.id, kind);
    // A counter that couldn't be set up: the place is kept (sending the form again would say "You already have a
    // workspace"), so the owner goes on and sets the counter up again from the dashboard's Home.
    const q = await newQueue(env, org.id, businessName, wifi.wifi);
    return json({ workspaceId: org.id, slug: q && q !== "full" ? q.slug : null });
  }

  // Your own name (Account).
  if (p === "/api/app/name" && request.method === "POST") {
    const name = cleanName(body.name);
    if (!name) return json({ error: "Type your name." }, 400);
    if (name !== session.user.name) await auth.api.updateUser({ body: { name }, headers: request.headers });
    return json({ ok: true, name });
  }

  // What kind of place (D9), changed later in Settings. Owner only.
  if (p === "/api/app/place-kind" && request.method === "POST") {
    const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId : "";
    const w = (await workspacesOf(env.DB, userId)).find((x) => x.id === workspaceId);
    if (!w || w.role !== "owner") return json({ error: "Only the owner can change this." }, 403);
    const kind = parseKind(body.kind);
    if (!kind) return json({ error: "Pick what kind of place it is." }, 400);
    await setPlaceKind(env.DB, w.id, kind);
    // The kind picks the customer words, and rides along with the cached queue lookup: drop it here at once
    // (other Worker instances catch up within 30 s).
    for (const q of await queuesOf(env.DB, w.id)) forgetSlug(q.slug);
    return json({ ok: true, kind, word: placeWord(kind) });
  }

  if (p === "/api/app/queues" && request.method === "POST") {
    const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId : "";
    const name = cleanName(body.name);
    if (!name) return json({ error: "Please enter a queue name." }, 400);
    const w = (await workspacesOf(env.DB, userId)).find((x) => x.id === workspaceId);
    if (!w || w.role !== "owner") return json({ error: "Only the owner can add queues." }, 403);
    const { state, limits } = await shopAccess(env.DB, w.id);
    const full402 = () => {
      const n = limits.queues;
      return json({ error: "upgrade", limit: "queues", message: `Your plan has ${n} counter${n === 1 ? "" : "s"}. More counters come with ${state.plan === "pro" ? "Max" : "Pro"}.` }, 402);
    };
    if ((await queuesOf(env.DB, w.id)).length >= limits.queues) return full402();
    const q = await newQueue(env, w.id, name, null, limits.queues);
    if (q === "full") return full402();
    if (!q) return json({ error: SETUP_FAILED }, 503);
    return json({ id: q.id, slug: q.slug });
  }

  // ---------- team: invites and staff (owner only, checked on every call) ----------
  const origin = (env.PUBLIC_URL || new URL(request.url).origin).replace(/\/$/, "");
  const ownerOf = async (workspaceId: string): Promise<boolean> => !!workspaceId && allows("owner", await roleIn(env, session.user, workspaceId));
  if (p === "/api/app/park" || p.startsWith("/api/app/park/")) return handleParkApi(request, env, p, body, origin, ownerOf);
  const teamOf = async (workspaceId: string) => {
    const now = Date.now();
    const [{ state, limits }, members, invites] = await Promise.all([shopAccess(env.DB, workspaceId, now), membersOf(env.DB, workspaceId), invitesOf(env.DB, workspaceId, now)]);
    return { plan: state.plan, limits, members, invites, seatsLeft: seatsLeft(limits.people, members.length, invites.length) };
  };
  const inviteLink = (id: string) => `${origin}/invite/${id}`;

  if (p === "/api/app/team" && request.method === "GET") {
    const workspaceId = new URL(request.url).searchParams.get("workspaceId") ?? "";
    if (!(await ownerOf(workspaceId))) return json({ error: "Only the owner can see the team." }, 403);
    const t = await teamOf(workspaceId);
    const homes = await homeCountersOf(env.DB, workspaceId);
    return json({
      plan: t.plan, limits: t.limits, seatsLeft: t.seatsLeft,
      queues: (await queuesOf(env.DB, workspaceId)).map((q) => ({ id: q.id, name: q.name })),
      members: t.members.map((m) => ({ userId: m.userId, name: m.name, email: m.email, role: m.role, joined: m.createdAt, you: m.userId === userId, counterId: homes.get(m.userId) ?? null })),
      invites: t.invites.map((i) => ({ id: i.id, email: i.email, createdAt: i.createdAt, expiresAt: i.expiresAt, link: inviteLink(i.id), counterId: homes.get(inviteKey(i.id)) ?? null })),
    });
  }

  if (p === "/api/app/invites" && request.method === "POST") {
    const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId : "";
    if (!(await ownerOf(workspaceId))) return json({ error: "Only the owner can invite staff." }, 403);
    const email = normEmail(body.email);
    const t = await teamOf(workspaceId);
    const problem = inviteProblem(email, { ownEmail: session.user.email, memberEmails: t.members.map((m) => m.email), liveInviteEmails: t.invites.map((i) => i.email), seatsLeft: t.seatsLeft });
    if (problem) return json({ error: problem }, t.seatsLeft === 0 && !problem.startsWith("Enter") ? 402 : 400);
    const counterId = typeof body.counterId === "string" && body.counterId ? body.counterId : null;
    if (counterId && !(await queuesOf(env.DB, workspaceId)).some((q) => q.id === counterId)) return json({ error: "No such counter." }, 400);
    const inv = await createInvite(env.DB, workspaceId, email, userId, Date.now(), t.limits.people);
    // Another invite got in between the check above and now (a double tap, or two tabs).
    if (!inv) return json({ error: "Your team just changed. Reload and try again." }, 409);
    if (counterId) await setHomeCounter(env.DB, workspaceId, inviteKey(inv.id), counterId);
    return json({ id: inv.id, email: inv.email, link: inviteLink(inv.id), expiresAt: inv.expiresAt });
  }

  if ((m = p.match(/^\/api\/app\/invites\/([a-f0-9]{24})\/cancel$/)) && request.method === "POST") {
    const inv = await inviteById(env.DB, m[1]!);
    if (!inv || !(await ownerOf(inv.organizationId))) return json({ error: "Only the owner can cancel this invite." }, 403);
    if (inv.status === "pending") await setInviteStatus(env.DB, inv.id, "canceled");
    await setHomeCounter(env.DB, inv.organizationId, inviteKey(inv.id), null);
    return json({ ok: true });
  }

  if ((m = p.match(/^\/api\/app\/invites\/([a-f0-9]{24})\/accept$/)) && request.method === "POST") {
    const now = Date.now();
    const inv = await inviteById(env.DB, m[1]!);
    const already = inv ? !!(await memberRole(env.DB, userId, inv.organizationId)) : false;
    const t = inv ? await teamOf(inv.organizationId) : null;
    const seats = t ? seatsForAccept(t.limits.people, t.members.length, t.invites.length) : null;
    const problem = acceptProblem(inv, session.user.email, now, already, seats);
    if (problem) return json({ error: problem }, 400);
    if (!already) await addMember(env.DB, inv!.organizationId, userId, now);
    if (inv!.status === "pending") await setInviteStatus(env.DB, inv!.id, "accepted");
    await moveInviteHome(env.DB, inv!.organizationId, inv!.id, userId);
    // Land on the counter the owner picked for this invite, else the first one.
    const queues = await queuesOf(env.DB, inv!.organizationId);
    const home = (await homeCountersOf(env.DB, inv!.organizationId)).get(userId);
    const q = queues.find((x) => x.id === home) ?? queues[0];
    return json({ ok: true, workspaceId: inv!.organizationId, slug: q ? q.slug : null });
  }

  if (p === "/api/app/members/remove" && request.method === "POST") {
    const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId : "";
    const target = typeof body.userId === "string" ? body.userId : "";
    if (!(await ownerOf(workspaceId))) return json({ error: "Only the owner can remove staff." }, 403);
    if (target === userId) return json({ error: "You can't remove yourself." }, 400);
    if (!(await removeMember(env.DB, workspaceId, target))) return json({ error: "That person isn't staff on this team." }, 404);
    await setHomeCounter(env.DB, workspaceId, target, null);
    return json({ ok: true });
  }

  // Which counter a staff member (or an invited person) opens to. counterId null = the first counter.
  if (p === "/api/app/home-counter" && request.method === "POST") {
    const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId : "";
    if (!(await ownerOf(workspaceId))) return json({ error: "Only the owner can do this." }, 403);
    const counterId = typeof body.counterId === "string" && body.counterId ? body.counterId : null;
    if (counterId && !(await queuesOf(env.DB, workspaceId)).some((q) => q.id === counterId)) return json({ error: "No such counter." }, 400);
    let who = "";
    if (typeof body.userId === "string" && body.userId) {
      const m = (await membersOf(env.DB, workspaceId)).find((x) => x.userId === body.userId);
      if (!m || m.role === "owner") return json({ error: "That person isn't staff on this team." }, 404);
      who = m.userId;
    } else if (typeof body.inviteId === "string") {
      const inv = await inviteById(env.DB, body.inviteId);
      if (!inv || inv.organizationId !== workspaceId || inv.status !== "pending") return json({ error: "That invite isn't open any more." }, 404);
      who = inviteKey(inv.id);
    } else return json({ error: "bad request" }, 400);
    await setHomeCounter(env.DB, workspaceId, who, counterId);
    return json({ ok: true, counterId });
  }

  // ---------- branding (owner of a paid shop) ----------
  if (p === "/api/app/branding" && request.method === "GET") {
    const workspaceId = new URL(request.url).searchParams.get("workspaceId") ?? "";
    if (!(await ownerOf(workspaceId))) return json({ error: "Only the owner can see the branding." }, 403);
    const { plan, branding } = await brandingFor(env.DB, workspaceId);
    return json({ plan, accent: branding.accent, paper: branding.paper, logo: logoUrl(branding.logoKey), accents: ACCENTS, papers: PAPERS });
  }

  if (p === "/api/app/branding" && request.method === "POST") {
    const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId : "";
    if (!(await ownerOf(workspaceId))) return json({ error: "Only the owner can change the branding." }, 403);
    const { plan, branding } = await brandingFor(env.DB, workspaceId);
    if (!isPaid(plan)) return json({ error: "upgrade", message: "Branding comes with Pro." }, 402);
    // null = back to Aqona's colours.
    const accent = body.accent === null ? null : normHex(body.accent);
    const paper = body.paper === null ? null : normHex(body.paper);
    if (body.accent !== null && !accent) return json({ error: "Pick a main colour." }, 400);
    if (body.paper !== null && !paper) return json({ error: "Pick a ticket paper colour." }, 400);
    const problem = (accent && accentProblem(accent)) || (paper && paperProblem(paper));
    if (problem) return json({ error: problem }, 400);
    let logoKey = branding.logoKey;
    if (body.removeLogo === true && logoKey) { await env.LOGOS.delete(logoKey); logoKey = null; }
    await saveBranding(env.DB, workspaceId, { accent, paper, logoKey });
    return json({ ok: true, accent, paper, logo: logoUrl(logoKey) });
  }

  // ---------- reports (owner of a paid shop): all counters, or one ----------
  if (p === "/api/app/reports" && request.method === "GET") {
    const q = new URL(request.url).searchParams;
    const workspaceId = q.get("workspaceId") ?? "";
    if (!(await ownerOf(workspaceId))) return json({ error: "Only the owner can see reports." }, 403);
    const { plan } = await brandingFor(env.DB, workspaceId);
    if (!isPaid(plan)) return json({ error: "upgrade", message: "Reports come with Pro." }, 402);
    const span = q.get("days") === "30" ? 30 : 7;
    const all = await queuesOf(env.DB, workspaceId);
    const queueId = q.get("queueId") ?? "";
    const chosen = queueId ? all.filter((x) => x.id === queueId) : all;
    if (!chosen.length) return json({ error: "No such counter." }, 404);
    const now = Date.now();
    // A day of margin either side, so time zones a few hours apart still line up on dates.
    const from = new Date(now - (span + 1) * 86_400_000).toISOString().slice(0, 10);
    const parts = await Promise.all(chosen.map(async (x) => {
      const r = await stubFor(env, x).fetch(new Request("https://queue/internal/report?from=" + from));
      return r.ok ? ((await r.json()) as { days: DaySummary[]; today: DaySummary; timeZone: string }) : null;
    }));
    const ok = parts.filter((x): x is NonNullable<typeof x> => !!x);
    const timeZone = ok[0]?.timeZone ?? "Asia/Manila";
    const report = buildReport(ok.flatMap((x) => [...x.days, x.today]), { now, timeZone, span });
    return json({ ...report, span, today: localDate(now, timeZone), queues: all.map((x) => ({ id: x.id, name: x.name })), queueId: queueId || null });
  }

  // ---------- activity log (owner of a paid shop): one day, all counters or one; JSON or CSV ----------
  if (p === "/api/app/log" && request.method === "GET") {
    const q = new URL(request.url).searchParams;
    const workspaceId = q.get("workspaceId") ?? "";
    if (!(await ownerOf(workspaceId))) return json({ error: "Only the owner can see the activity log." }, 403);
    const { plan } = await brandingFor(env.DB, workspaceId);
    if (!isPaid(plan)) return json({ error: "upgrade", message: "The activity log comes with Pro." }, 402);
    const all = await queuesOf(env.DB, workspaceId);
    const queueId = q.get("queueId") ?? "";
    const chosen = queueId ? all.filter((x) => x.id === queueId) : all;
    if (!chosen.length) return json({ error: "No such counter." }, 404);
    const askDate = q.get("date") ?? "";
    const date = /^\d{4}-\d{2}-\d{2}$/.test(askDate) ? askDate : "";
    const parts = await Promise.all(chosen.map(async (x) => {
      const r = await stubFor(env, x).fetch(new Request("https://queue/internal/log" + (date ? "?date=" + date : "")));
      const d = r.ok ? ((await r.json()) as { events: LogEvent[]; dates: string[]; timeZone: string }) : null;
      return d ? { ...d, counter: x.name.split(" · ")[1] || x.name } : null;
    }));
    const ok = parts.filter((x): x is NonNullable<typeof x> => !!x);
    const timeZone = ok[0]?.timeZone ?? "Asia/Manila";
    const today = localDate(Date.now(), timeZone);
    const rows = toRows(ok.flatMap((x) => x.events.map((e) => ({ ...e, counter: x.counter }))));
    const day = date || today;
    if (q.get("format") === "csv") {
      return new Response(toCsv(rows, timeZone), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="aqona-activity-${day}.csv"` } });
    }
    const dates = [...new Set([today, ...ok.flatMap((x) => x.dates)])].sort().reverse().slice(0, 90);
    return json({ date: day, today, timeZone, dates, rows, queues: all.map((x) => ({ id: x.id, name: x.name })), queueId: queueId || null });
  }

  if ((m = p.match(/^\/api\/app\/queues\/([0-9a-f-]{36})$/)) && request.method === "DELETE") {
    const row = await env.DB.prepare("select id, workspace_id, slug, name, created_at from queue where id = ?").bind(m[1]).first<QueueRow>();
    if (!row || !allows("owner", await roleIn(env, session.user, row.workspace_id))) return json({ error: "Only the owner can delete this queue." }, 403);
    await deleteQueue(env, row);
    return json({ ok: true });
  }

  if (p === "/api/app/account" && request.method === "DELETE") {
    if (body.confirm !== "DELETE") return json({ error: 'Type DELETE to confirm.' }, 400);
    const owned = (await workspacesOf(env.DB, userId)).filter((x) => x.role === "owner");
    // Stop every auto-renew at its provider first, so nobody is charged for a shop that no longer exists.
    // One we can't reach stops the deletion (nothing is deleted yet). Payment records themselves are kept.
    const renewing = (await Promise.all(owned.map((w) => subscriptionsOf(env.DB, w.id)))).flat()
      .filter((x) => x.status === "pending" || x.status === "active" || x.status === "past_due");
    if (renewing.some((x) => !providerApi(env, x.provider))) return json({ error: "We couldn't stop your plan's auto-renew. Message Aqona before deleting your account." }, 409);
    try {
      for (const x of renewing) {
        await providerApi(env, x.provider)!.cancel(x.providerRef, false);
        await setSubscription(env.DB, x.id, { status: "canceled", cancelAtPeriodEnd: false });
      }
    } catch (e) {
      // PayMongo down: nothing is deleted. Any auto-renew already stopped stays stopped (and shows so in Billing).
      console.error("account delete: couldn't stop auto-renew", e instanceof Error ? e.message : e);
      return json({ error: "We couldn't stop your plan's auto-renew. Message Aqona before deleting your account." }, 409);
    }
    // The PayMongo customer id we kept for this person is no longer needed (PayMongo keeps its own records).
    await env.DB.prepare('delete from "billing_ref" where kind = ? and key = ?').bind("customer", userId).run();
    // Workspaces this person owns go with them (one owner per workspace), including every queue's live data.
    for (const w of owned) {
      for (const q of await queuesOf(env.DB, w.id)) await deleteQueue(env, q);
      const logo = (await brandingFor(env.DB, w.id)).branding.logoKey;
      if (logo) await env.LOGOS.delete(logo);
      for (const photo of await listMenu(env.DB, w.id)) await env.LOGOS.delete(photo.key);
      for (const promo of await listPhotos(env.DB, PROMO_LIST, w.id)) await env.LOGOS.delete(promo.thumbKey ? [promo.key, promo.thumbKey] : [promo.key]);
      // Its "passed 300 a day" days go too (best effort; they're only an admin hint).
      await env.DB.prepare('delete from "ticket_allowance_day" where workspace_id = ?').bind(w.id).run().catch(() => {});
      await env.DB.prepare('delete from "organization" where id = ?').bind(w.id).run();
    }
    // Sessions, sign-in methods and memberships go with the user (foreign keys cascade).
    await env.DB.prepare('delete from "user" where id = ?').bind(userId).run();
    return json({ ok: true });
  }

  return json({ error: "not found" }, 404);
}
