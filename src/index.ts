// Worker entry: serves the pages, runs accounts (/api/auth/*), and passes each queue's calls and live
// connections to that queue's Durable Object after checking who may make them.

import STAFF_HTML from "./pages/staff.html";
import POSTER_HTML from "./pages/poster.html";
import CUSTOMER_HTML from "./pages/customer.html";
import REPORT_HTML from "./pages/report.html";
import UNAVAILABLE_HTML from "./pages/unavailable.html";
import NOTFOUND_HTML from "./pages/notfound.html";
import PICK_HTML from "./pages/pick.html";
import PARK_INVITE_HTML from "./pages/park-invite.html";
import { listedIn, parkByToken, parkOf, parkPage } from "./park.ts";
import { pickList } from "./pick.ts";
import type { CounterInfo } from "./pick.ts";
import { REPORT_REASONS, insertReport, parseReport } from "./moderation.ts";
import { MENU_KEY, publicMenu, workspaceOfMenuKey } from "./menu.ts";
import { PROMO_KEY, promosForPage } from "./promos.ts";
import type { MenuPhoto } from "./menu.ts";
import HOME_HTML from "./pages/home.html";
import LOGIN_HTML from "./pages/login.html";
import APP_HTML from "./pages/app.html";
import PRIVACY_HTML from "./pages/privacy.html";
import ABOUT_HTML from "./pages/about.html";
import INVITE_HTML from "./pages/invite.html";
import DISPLAY_HTML from "./pages/display.html";
import ADMIN_HTML from "./pages/admin.html";

export { QueueDO } from "./queue-do.ts";
import { createAuth, deleteExpiredSignIns, getSession, signInMethods } from "./auth.ts";
import { handleAppApi } from "./app-api.ts";
import { handleAdmin } from "./admin-api.ts";
import { billingPage, handleBillingApi, paymongoWebhook } from "./billing-api.ts";
import { recheckCheckouts, recheckRenewals, stopCancelledRenewals } from "./billing/events.ts";
import { allows, canManage, classifyQueuePath, isSuperadmin } from "./access.ts";
import type { Role } from "./access.ts";
import { findQueueBySlug, queuesOf, renameQueue, roleIn } from "./queues.ts";
import { KIND_SQL, parseKind, WORDS_HEADER, wordsOfKind } from "./place-kind.ts";
import type { QueueRow } from "./queues.ts";
import type { CustomerView, PublicTicket, Settings } from "./queue-core.ts";
import { ADMIN_HEADER, wifiInfo } from "./queue-core.ts";
import { WINDOWS_HEADER } from "./windows.ts";
import { safeJson, fill, escHtml, safeNext, withPageNonce } from "./html.ts";
import { guardJoin } from "./join-guard.ts";
import { inviteById, isLive } from "./team.ts";
import { LOGO_KEY, brandCss, brandingOf, pageBrand } from "./branding.ts";
import { cachedAccess, cachedBranding, cachedMenu, cachedOff, cachedPromos, forgetShops, placeCounters } from "./shop-cache.ts";
import { shopAccess } from "./periods.ts";
import type { ShopAccess } from "./periods.ts";
import { staffPaused } from "./over-limit.ts";
import { ACTOR_HEADER } from "./activity.ts";
import { newNonce, sameOrigin, withSecurityHeaders } from "./security.ts";
import { checkHealth, healthResponse } from "./health.ts";
import { passedAllowance, recordPassed } from "./ticket-allowance.ts";
import { manilaDay } from "./plan-state.ts";
import { homeJsonLd, llmsTxt, robotsTxt, siteVerificationFile, sitemapXml, withRobotsHeader } from "./seo.ts";

interface QueueInfo { queueName: string; waiting: number; waitMin: number | null; nextNum: number; nearbyOnly: boolean; paused?: boolean; language?: "en" | "fil" }

const send = (body: BodyInit | null, type: string, extra: Record<string, string> = {}, status = 200): Response =>
  new Response(body, { status, headers: { "Content-Type": type, ...extra } });
const html = (body: string, status = 200): Response => send(body, "text/html; charset=utf-8", { "Cache-Control": "no-store" }, status);
const json = (obj: unknown, status = 200): Response => send(JSON.stringify(obj), "application/json", {}, status);
const redirect = (to: string): Response => new Response(null, { status: 302, headers: { Location: to } });
/** A queue address that leads nowhere. `forward`: the page asked for under /q/<slug>; staff pages get a way back to the dashboard. */
const notFound = (forward = ""): Response =>
  html(fill(NOTFOUND_HTML, { MODE: safeJson(/^\/(staff|qr)(\/|$)/.test(forward) ? "staff" : "customer") }), 404);

const isPage = (forward: string): boolean => !forward.startsWith("/api/") && !forward.startsWith("/ws/");

const crossSite = (): Response => json({ error: "This request didn't come from an Aqona page." }, 403);
const isUpgrade = (request: Request): boolean => request.headers.get("Upgrade")?.toLowerCase() === "websocket";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const path = new URL(request.url).pathname;
    // Every page's own <script> tags get this response's nonce; the policy then refuses any other script.
    const nonce = newNonce();
    try {
      return withRobotsHeader(withSecurityHeaders(await withPageNonce(nonce, () => handle(request, env, ctx)), path, nonce), path);
    } finally {
      // An owner, admin or billing write may have changed what customers see: this instance reads the database again.
      // (The billing status call is a GET, but it can record a payment.)
      if ((request.method !== "GET" && /^\/api\/(app|admin|billing)\//.test(path)) || path === "/api/app/billing/status") forgetShops();
    }
  },
  // Hourly billing check: stop cancelled PayMongo auto-renews whose charge is near, settle unpaid checkouts
  // (closed if PayMongo dropped them, applied if paid), and catch renewals whose notice was lost (src/billing/events.ts). Expired sign-ins are deleted too.
  // Each part runs even if another fails.
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const jobs = { stopped: stopCancelledRenewals, checkouts: recheckCheckouts, renewals: recheckRenewals, "expired sign-ins": (e: Env) => deleteExpiredSignIns(e.DB) };
    for (const [name, job] of Object.entries(jobs)) {
      try { const n = await job(env); if (n) console.log(`hourly: ${name} ${n}`); }
      catch (e) { console.error(`hourly: ${name} failed`, e instanceof Error ? e.message : e); }
    }
  },
} satisfies ExportedHandler<Env>;

async function handle(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const p = url.pathname;
  // PUBLIC_URL lets local testing put a phone-reachable address in the QR (e.g. http://192.168.1.5:8787).
  const origin = (env.PUBLIC_URL || url.origin).replace(/\/$/, "");
  // Our own pages, for the cross-site check on signed-in calls (Better Auth checks its own /api/auth/* calls).
  const ownOrigins = [url.origin, new URL(origin).origin];
  let m: RegExpMatchArray | null;

  if (p.startsWith("/api/auth/")) return createAuth(env, request).handler(request);

  // Signed-in visitors don't see "Log in" / "Start free": they get a link to their dashboard instead.
  if (p === "/") {
    const home = fill(HOME_HTML, { ORIGIN: origin, JSONLD: homeJsonLd(origin) });
    return (await signedIn(env, request)) ? forSignedIn(home) : html(home);
  }
  // PayMongo's notices about payments. Public, but nothing is read unless PayMongo's signature checks out.
  if (p === "/api/billing/webhook/paymongo" && request.method === "POST") return paymongoWebhook(request, env);
  if (p === "/privacy") return html(PRIVACY_HTML);
  if (p === "/about") return html(ABOUT_HTML);
  // "Start free" and "Log in" are one page now; old /start links keep working.
  if (p === "/start") return redirect((await signedIn(env, request)) ? "/app" : "/login");
  if (p === "/login" || p === "/app" || p.startsWith("/app/billing/") || p.startsWith("/api/app/")) {
    const auth = createAuth(env, request);
    const session = await getSession(auth, request);
    if (p === "/login") {
      const next = safeNext(url.searchParams.get("next"), url.origin);
      if (session) return redirect(next);
      return html(fill(LOGIN_HTML, { METHODS: safeJson(signInMethods(env)), TURNSTILE_SITE: env.TURNSTILE_SITE_KEY, NEXT: safeJson(next), MODE: safeJson({ admin: false, signedInAs: null }) }));
    }
    if (p === "/app") return session ? html(fill(APP_HTML, {})) : redirect("/login?next=/app");
    // Around checkout: the test checkout page and the "checking your payment" page.
    if (p.startsWith("/app/billing/")) return session ? billingPage(request, env, session) : redirect("/login?next=" + encodeURIComponent(p + url.search));
    if (request.method !== "GET" && !sameOrigin(request, ownOrigins)) return crossSite();
    if (p.startsWith("/api/app/billing")) return session ? handleBillingApi(request, env, session) : json({ error: "log in first" }, 401);
    return handleAppApi(request, env, auth, session);
  }

  // Aqona's admin screen, with its own sign-in page (/admin/login). Signed out, /admin goes to that page;
  // a signed-in person who isn't one of Aqona's own people gets a plain "Not found", and so does the admin API.
  if (p === "/admin" || p === "/admin/login" || p.startsWith("/api/admin/")) {
    const auth = createAuth(env, request);
    const session = hasSessionCookie(request) ? await getSession(auth, request) : null;
    const isAdmin = !!session && isSuperadmin(session.user.email, env.SUPERADMIN_EMAILS);
    if (p === "/admin/login") {
      if (isAdmin) return redirect("/admin");
      // Signing in comes back here: an admin goes on to /admin, anyone else is told this account isn't one.
      return html(fill(LOGIN_HTML, {
        METHODS: safeJson(signInMethods(env)), TURNSTILE_SITE: env.TURNSTILE_SITE_KEY, NEXT: safeJson("/admin/login"),
        MODE: safeJson({ admin: true, signedInAs: session ? session.user.email : null }),
      }));
    }
    if (!session && p === "/admin") return redirect("/admin/login");
    if (!isAdmin) return new Response("Not found", { status: 404 });
    if (p === "/admin") return html(fill(ADMIN_HTML, { ADMIN_EMAIL: escHtml(session.user.email) }));
    if (request.method !== "GET" && !sameOrigin(request, ownOrigins)) return crossSite();
    return handleAdmin(request, env, session);
  }

  // A staff invite link. Anyone with the link sees which shop it's for; joining needs the invited email.
  if ((m = p.match(/^\/invite\/([a-f0-9]{24})$/))) {
    const inv = await inviteById(env.DB, m[1]!);
    const session = await getSession(createAuth(env, request), request);
    const names = inv ? await env.DB.prepare('select o.name as shop, u.name as inviter from "organization" o, "user" u where o.id = ? and u.id = ?')
      .bind(inv.organizationId, inv.inviterId).first<{ shop: string; inviter: string }>() : null;
    const state = !inv || !names ? "missing" : inv.status === "canceled" ? "canceled" : inv.status === "accepted" ? "used" : !isLive(inv, Date.now()) ? "expired" : "ok";
    const info = { id: inv?.id ?? "", state, shop: names?.shop ?? "", inviter: names?.inviter ?? "", email: inv?.email ?? "", me: session?.user.email ?? null };
    return html(fill(INVITE_HTML, { INVITE: safeJson(info) }));
  }

  // A food park's list of stalls (its printed QR opens this).
  if ((m = p.match(/^\/p\/([a-z0-9-]{1,40})\/?$/)) && request.method === "GET") {
    const park = await parkPage(env, m[1]!);
    if (!park || park.state === "off") return notFound("");
    const b = pageBrand(park.state === "open" ? "max" : "free", await cachedBranding(env.DB, park.workspaceId));
    return html(fill(PICK_HTML, { BRAND_CSS: brandCss(b), PICK: safeJson({
      place: park.name, logo: b.logo || "", lang: park.language, words: "park", closed: park.state === "closed", counters: park.stalls,
    }) }));
  }
  // A food park's invite link: a shop's owner picks which counter to list.
  if ((m = p.match(/^\/park-invite\/([a-f0-9]{24})$/))) {
    const park = await parkByToken(env.DB, m[1]!);
    const session = await getSession(createAuth(env, request), request);
    const open = !!park && (await shopAccess(env.DB, park.workspaceId)).state.plan === "max";
    const shops = open && session ? (await env.DB.prepare('select o.id, o.name from "member" m join "organization" o on o.id = m."organizationId" where m."userId" = ? and m.role = \'owner\'').bind(session.user.id).all<{ id: string; name: string }>()).results : [];
    const counters = (await Promise.all(shops.map(async (s) => {
      const listed = await listedIn(env.DB, s.id);
      return (await queuesOf(env.DB, s.id)).map((q) => ({ id: q.id, name: q.name, park: listed.get(q.id) ?? null }));
    }))).flat();
    return html(fill(PARK_INVITE_HTML, { INVITE: safeJson({ state: !park ? "missing" : open ? "ok" : "closed", token: m[1]!, park: park?.name ?? "", signedIn: !!session, counters }) }));
  }

  // Shop logos (Branding). Keys are random, so each one is cached for good; a new upload gets a new key.
  if ((m = p.match(/^\/logo\/(.+)$/)) && LOGO_KEY.test(m[1]!)) {
    const obj = await env.LOGOS.get(m[1]!);
    if (!obj) return new Response("Not found", { status: 404 });
    return new Response(obj.body, { headers: {
      "Content-Type": obj.httpMetadata?.contentType ?? "application/octet-stream",
      "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff",
    } });
  }

  // Menu photos and promo posters. Random keys, cached for good; a turned-off shop's photos are only for Aqona's admins.
  if ((p.startsWith("/menu/") && MENU_KEY.test(p.slice(1))) || (p.startsWith("/promo/") && PROMO_KEY.test(p.slice(1)))) {
    const key = p.slice(1);
    const off = await cachedOff(env.DB, workspaceOfMenuKey(key));
    if (off && !(await isAdminViewer(env, request))) return new Response("Not found", { status: 404 });
    const obj = await env.LOGOS.get(key);
    if (!obj) return new Response("Not found", { status: 404 });
    return new Response(obj.body, { headers: {
      "Content-Type": obj.httpMetadata?.contentType ?? "application/octet-stream",
      "Cache-Control": off ? "private, no-store" : "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff",
    } });
  }

  if (p === "/healthz") return healthResponse(await checkHealth({ db: env.DB, queue: env.QUEUE }));
  // /sw.js, /modal.js, /icon.svg, /og.png, /badge.png and /icon-192.png are static files in public/ (wrangler.jsonc "assets").
  const verify = siteVerificationFile(p);
  if (verify) return send(verify.body, verify.type);
  if (p === "/robots.txt") return send(robotsTxt(origin), "text/plain; charset=utf-8", { "Cache-Control": "public, max-age=3600" });
  if (p === "/llms.txt") return send(llmsTxt(origin), "text/plain; charset=utf-8", { "Cache-Control": "public, max-age=3600" });
  if (p === "/sitemap.xml") return send(sitemapXml(origin), "application/xml", { "Cache-Control": "public, max-age=3600" });
  if (p === "/manifest.json") return send(manifest("/", "/"), "application/manifest+json");

  // The single public queue from before accounts is retired.
  if (p === "/staff") return redirect("/login");
  if (p === "/join" || /^\/t\/[a-f0-9]{12}$/.test(p)) return redirect("/");

  if ((m = p.match(/^\/q\/([a-z0-9-]{1,40})(\/.*)?$/))) {
    const row = await findQueueBySlug(env.DB, m[1]!);
    if (!row) return notFound(m[2] ?? ""); // no Durable Object is created for an unknown address
    const route = classifyQueuePath(m[2] ?? "", request.method);
    if (!route) return notFound();
    // "Report this shop" works for every shop, also one Aqona turned off.
    if (route.forward === "/report" || route.forward === "/api/report") return reportRoute(request, env, row, route.forward);
    // A shop Aqona turned off: unavailable to everyone (customers, staff, owner) except Aqona's own people.
    // (The queue keeps its own "off" flag too, for when this instance's cached lookup is out of date.)
    let admin = row.blocked ? await isAdminViewer(env, request) : false;
    if (row.blocked && !admin) return unavailable(row, route.forward);
    let role: Role | null = null;
    let actor = "";
    // The shop's plan and what's over its limits, read once and only where it matters.
    const needsPlan = route.need !== "public" || ["/join", "/display", "/qr", "/pick", "/api/join", "/api/promos"].includes(route.forward) || route.forward.startsWith("/t/");
    // Customers' pages read it through a 30 s cache; staff and owner calls always read the database.
    const fresh = route.need !== "public";
    const access = !needsPlan ? null : fresh ? await shopAccess(env.DB, row.workspace_id) : await cachedAccess(env.DB, row.workspace_id);
    if (route.need !== "public") {
      // Staff and owner actions, and the staff live connection, only from our own pages: another site can't
      // make a signed-in visitor's browser tap Notify, start a new day, or read the queue over a socket.
      if ((request.method !== "GET" || isUpgrade(request)) && !sameOrigin(request, ownOrigins)) return crossSite();
      const session = await getSession(createAuth(env, request), request);
      if (!session) return isPage(route.forward) ? redirect("/login?next=" + encodeURIComponent(p)) : json({ error: "log in first" }, 401);
      role = await roleIn(env, session.user, row.workspace_id);
      actor = (session.user.name || session.user.email || "").slice(0, 80);
      admin = isSuperadmin(session.user.email, env.SUPERADMIN_EMAILS);
      if (!allows(route.need, role)) {
        const why = role ? "Only the owner can do this." : "You are not on this queue's team.";
        return isPage(route.forward) ? html(`<!doctype html><meta charset=utf-8><p>${why}</p>`, 403) : json({ error: why }, 403);
      }
      // Staff over the plan's people limit (newest first) can't use any counter until the shop renews.
      if (staffPaused(role, session.user.id, access!.overLimit)) {
        const why = "Your access here is paused until the owner renews the plan.";
        return isPage(route.forward) ? html(`<!doctype html><meta charset=utf-8><p>${why}</p>`, 402) : json({ error: why }, 402);
      }
    }
    try {
      return await queueRoute(request, env, row, route.forward, origin, role, actor, access, admin, ctx);
    } catch (e) {
      // The queue says the shop is off (this instance's cached lookup was out of date).
      if (e instanceof ShopOff) return unavailable(row, route.forward);
      throw e;
    }
  }

  return new Response("Not found", { status: 404 });
}

/** "This page is unavailable": the page, or the API answer every page knows. */
function unavailable(row: QueueRow, forward: string): Response {
  return isPage(forward)
    ? html(fill(UNAVAILABLE_HTML, { REPORT: `/q/${row.slug}/report` }), 403)
    : json({ error: "unavailable", message: "This page is unavailable." }, 403);
}
/** Thrown when the queue itself refuses because the shop is off. */
class ShopOff extends Error {}

// The menu on a customer page. If it can't be read (e.g. migration 0011 not applied yet), the page still opens, with no menu.
async function menuForPage(db: D1Database, workspaceId: string): Promise<MenuPhoto[]> {
  try { return await cachedMenu(db, workspaceId); }
  catch (e) { console.error("menu: couldn't read the menu", e instanceof Error ? e.message : e); return []; }
}

/** Whether the visitor is one of Aqona's own people (only checked for a shop that's turned off). */
async function isAdminViewer(env: Env, request: Request): Promise<boolean> {
  if (!hasSessionCookie(request)) return false;
  const session = await getSession(createAuth(env, request), request);
  return !!session && isSuperadmin(session.user.email, env.SUPERADMIN_EMAILS);
}

// Better Auth's session cookie ("__Secure-" in front on https). No cookie: skip the database lookup.
const hasSessionCookie = (request: Request): boolean => /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=/.test(request.headers.get("Cookie") ?? "");
async function signedIn(env: Env, request: Request): Promise<boolean> {
  return hasSessionCookie(request) && !!(await getSession(createAuth(env, request), request));
}

/** The home page for a signed-in visitor: "Log in" links go, "Start free" links open the dashboard. */
function forSignedIn(page: string): Response {
  const res = html(page);
  return new HTMLRewriter()
    .on('a[href="/login"]', { element: (el) => { el.remove(); } })
    .on('a[href="/start"]', { element: (el) => { el.setAttribute("href", "/app"); el.setInnerContent("Open dashboard"); } })
    .transform(res);
}

function manifest(startUrl: string, scope: string): string {
  return JSON.stringify({
    name: "Aqona", short_name: "Aqona", start_url: startUrl, scope,
    display: "standalone", background_color: "#E9EDF1", theme_color: "#E9EDF1",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
  });
}

/** The report form for a shop (GET /q/<slug>/report) and sending it (POST /q/<slug>/api/report). */
async function reportRoute(request: Request, env: Env, row: QueueRow, forward: string): Promise<Response> {
  if (forward === "/report") {
    const shop = await env.DB.prepare('select name from "organization" where id = ?').bind(row.workspace_id).first<{ name: string }>();
    // The counter's language for customers (English if the counter can't be asked, e.g. the shop is turned off).
    let lang = "en";
    if (!row.blocked) try {
      const r = await env.QUEUE.get(env.QUEUE.idFromName(row.id)).fetch(new Request("https://queue/api/info"));
      if (r.ok && ((await r.json()) as { language?: string }).language === "fil") lang = "fil";
    } catch { /* English */ }
    return html(fill(REPORT_HTML, { SHOP: safeJson(shop?.name ?? ""), BASE: safeJson(`/q/${row.slug}`), REASONS: safeJson(REPORT_REASONS), TURNSTILE_SITE: env.TURNSTILE_SITE_KEY, LANG: safeJson(lang) }));
  }
  let body: unknown;
  try { body = JSON.parse((await request.text()).slice(0, 4000)); } catch { return json({ error: "bad request" }, 400); }
  const r = parseReport(body);
  if (!r.ok) return json({ error: r.error }, 400);
  // The device address is only the rate-limit key; it is never stored.
  const g = await guardJoin({
    limiter: env.REPORT_LIMIT, secret: env.TURNSTILE_SECRET_KEY, token: request.headers.get("x-captcha-response"),
    // Limited per device and shop (not per counter): a shop's counters share one allowance.
    ip: request.headers.get("cf-connecting-ip"), hostname: new URL(request.url).hostname, queueId: row.workspace_id, action: "report",
  });
  if (!g.ok) return json({ error: g.error }, g.status);
  await insertReport(env.DB, { workspaceId: row.workspace_id, queueId: row.id, reason: r.reason, details: r.details });
  return json({ ok: true });
}

/** A request under /q/<slug>, already allowed. `forward` is the path inside the queue (e.g. /api/buzz/<id>). */
async function queueRoute(request: Request, env: Env, row: QueueRow, forward: string, origin: string, role: Role | null, actor = "", access: ShopAccess | null = null, admin = false, ctx?: ExecutionContext): Promise<Response> {
  const stub = env.QUEUE.get(env.QUEUE.idFromName(row.id));
  const base = `/q/${row.slug}`;
  // Reads the queue's own data; null when the queue is gone (deleted moments ago, still in the slug cache).
  const internal = async <T>(path: string): Promise<T | null> => {
    const r = await stub.fetch(new Request("https://queue" + path, { headers: admin ? { [ADMIN_HEADER]: "1" } : {} }));
    if (r.status === 403) throw new ShopOff();
    return r.ok ? ((await r.json()) as T) : null;
  };
  let m: RegExpMatchArray | null;
  // The shop's own colours and logo, on paid plans only (customer pages, poster, display screen).
  const brand = async () => pageBrand(access?.state.plan ?? "free", await (role ? brandingOf : cachedBranding)(env.DB, row.workspace_id));
  // Over the plan's counter limit: no new customers (people already waiting are still served).
  const paused = !!access?.paused.has(row.id);

  if (forward === "/staff") return html(fill(STAFF_HTML, { JOIN: origin + base, BASE: base, CAN_MANAGE: String(canManage(role)) }));
  // The "Now calling" screen for a TV at the counter: public, ticket numbers only.
  if (forward === "/display") {
    const info = await internal<QueueInfo>("/api/info");
    if (!info) return notFound();
    const b = await brand();
    return html(fill(DISPLAY_HTML, { JOIN: origin + base, BASE: base, QUEUE_NAME: escHtml(info.queueName || "Now calling"), BRAND_CSS: brandCss(b), LOGO: escHtml(b.logo), PAUSED: String(paused), LANG: safeJson(info.language === "fil" ? "fil" : "en"), PROMOS: safeJson(await promosForPage(() => cachedPromos(env.DB, row.workspace_id), access?.state.plan ?? "free")) }));
  }
  // The TV re-reads the shop's promos every 15 minutes (D1 only: the queue isn't woken).
  if (forward === "/api/promos") {
    return send(JSON.stringify({ promos: await promosForPage(() => cachedPromos(env.DB, row.workspace_id), access?.state.plan ?? "free") }), "application/json", { "Cache-Control": "no-store" });
  }
  // One QR for the whole place (D8 part 2b): every counter of this place, each with its own line. With one counter
  // there's nothing to pick: straight to its take-a-number page.
  if (forward === "/pick") {
    // Each counter's own queue says its name and line: one request each (a place has at most 10), so kept a few seconds.
    const { name, rows, infos } = await placeCounters.get(row.workspace_id, async () => {
      const [rows, place] = await Promise.all([
        queuesOf(env.DB, row.workspace_id),
        env.DB.prepare('select name from "organization" where id = ?').bind(row.workspace_id).first<{ name: string }>(),
      ]);
      const infos = rows.length <= 1 ? [] : await Promise.all(rows.map(async (q) => {
        const r = await env.QUEUE.get(env.QUEUE.idFromName(q.id)).fetch(new Request("https://queue/api/info")).catch(() => null);
        return r?.ok ? ((await r.json()) as CounterInfo & { language?: string }) : null;
      }));
      return { name: place?.name ?? "", rows, infos };
    });
    if (rows.length <= 1) return redirect(base);
    const b = await brand();
    const mine = infos[rows.findIndex((q) => q.id === row.id)];
    return html(fill(PICK_HTML, { BRAND_CSS: brandCss(b), PICK: safeJson({
      place: name, logo: b.logo || "", lang: mine?.language === "fil" ? "fil" : "en", words: wordsOfKind(row.kind),
      counters: pickList(rows, infos, access?.paused ?? new Set()),
    }) }));
  }
  if (forward === "/qr") {
    const info = await internal<QueueInfo>("/api/info");
    if (!info) return notFound(forward);
    const b = await brand();
    // Free Wi-Fi goes on the printed poster only when its password never changes.
    const st = await internal<{ settings: Settings }>("/api/state");
    const wifi = st ? wifiInfo({ ...st.settings }, true) : null;
    // Print kit (D8): the words follow the kind of place (D9) and the counter's language.
    const k = await env.DB.prepare(`select ${KIND_SQL} as kind from "organization" o where o.id = ?`).bind(row.workspace_id).first<{ kind: string | null }>();
    // The place's food park (Max): its QR can be printed here too. A closed park (Max ended) isn't offered.
    const park = access?.state.plan === "max" ? await parkOf(env.DB, row.workspace_id) : null;
    return html(fill(POSTER_HTML, { JOIN: origin + base, QUEUE_NAME: escHtml(info.queueName), BRAND_CSS: brandCss(b), LOGO: escHtml(b.logo), WIFI: safeJson(wifi), PAUSED: String(paused),
      PARK: safeJson(park && { name: park.name, url: `${origin}/p/${park.slug}`, slug: park.slug, language: park.language }),
      KIND: safeJson(parseKind(k?.kind)), LANG: safeJson(info.language === "fil" ? "fil" : "en"), SLUG: safeJson(row.slug),
      COUNTERS: String((await queuesOf(env.DB, row.workspace_id)).length) }));
  }
  if ((m = forward.match(/^\/manifest\/([a-f0-9]{12})\.json$/))) {
    return send(manifest(`${base}/t/${m[1]}`, `${base}/`), "application/manifest+json");
  }
  if (forward === "/join" || (m = forward.match(/^\/t\/([a-f0-9]{12})$/))) {
    let ticket: PublicTicket | null = null;
    let view: CustomerView | null = null;
    let info: QueueInfo | null;
    let notice = "";
    if (forward !== "/join" && m) {
      const d = await internal<{ ticket: PublicTicket | null; status: string; view: CustomerView; info: QueueInfo }>(`/api/ticket/${m[1]}`);
      if (!d) return notFound();
      ticket = d.ticket;
      view = d.ticket ? d.view : null;
      info = d.info;
      // Only which notice: the page words it in the customer's language.
      if (d.status === "reset") notice = "reset";
      else if (d.status === "gone") notice = "gone";
    } else {
      info = await internal<QueueInfo>("/api/info");
      if (!info) return notFound();
      info = { ...info, paused };
    }
    const b = await brand();
    return html(fill(CUSTOMER_HTML, {
      BRAND_CSS: brandCss(b), LOGO: escHtml(b.logo),
      TICKET: safeJson(ticket), VIEW: safeJson(view), QUEUE: safeJson(info), NOTICE: safeJson(notice), BASE: safeJson(base),
      VAPID: env.VAPID_PUBLIC_KEY || "", MANIFEST: ticket ? `${base}/manifest/${ticket.id}.json` : "/manifest.json",
      TURNSTILE_SITE: env.TURNSTILE_SITE_KEY, MENU: safeJson(publicMenu(await menuForPage(env.DB, row.workspace_id))),
      PROMOS: safeJson(await promosForPage(() => cachedPromos(env.DB, row.workspace_id), access?.state.plan ?? "free")),
      PLACE_WORDS: safeJson(wordsOfKind(row.kind)),
    }));
  }

  // "Take a number" is open to anyone: rate-limited, and checked with Turnstile when its secret is set.
  if (forward === "/api/join") {
    // 409, not 404/410: the customer page treats those as "this queue was closed".
    if (paused) return json({ error: "paused", message: "This counter is paused. Please ask the staff." }, 409);
    const g = await guardJoin({
      limiter: env.JOIN_LIMIT, secret: env.TURNSTILE_SECRET_KEY, token: request.headers.get("x-captcha-response"),
      ip: request.headers.get("cf-connecting-ip"), hostname: new URL(request.url).hostname, queueId: row.id,
    });
    if (!g.ok) return json({ error: g.error }, g.status);
  }

  // Public live connections (a phone's ticket, the TV): limited per queue and IP, so one script can't open
  // thousands. A phone that's refused falls back to polling every 10 s.
  if (forward.startsWith("/ws/") && forward !== "/ws/staff") {
    const { success } = await env.WS_LIMIT.limit({ key: `${row.id}:${request.headers.get("cf-connecting-ip") ?? "unknown"}` });
    if (!success) return json({ error: "busy" }, 429);
  }

  // API calls and live connections: same request, path rewritten to the queue's own route.
  const target = new URL(request.url);
  target.pathname = forward;
  // Who did it, for the Activity log: set here from the signed-in person only (a header sent from outside is dropped).
  const fwd = new Request(target.toString(), request);
  fwd.headers.delete(ACTOR_HEADER);
  if (actor) fwd.headers.set(ACTOR_HEADER, encodeURIComponent(actor));
  // Aqona's own people may look at a shop that's turned off; set here only, never taken from outside.
  fwd.headers.delete(ADMIN_HEADER);
  if (admin) fwd.headers.set(ADMIN_HEADER, "1");
  // The plan's serving windows per counter, so the queue knows which windows are active; set here only.
  fwd.headers.delete(WINDOWS_HEADER);
  // Only from a staff or owner call: a customer's cached plan could undo an upgrade for a moment.
  if (access && role) fwd.headers.set(WINDOWS_HEADER, String(access.limits.windows));
  // The place's customer words ("Your order is ready" or "It's your turn"), for the lock-screen alert; set here only.
  fwd.headers.delete(WORDS_HEADER);
  if (row.kind !== undefined) fwd.headers.set(WORDS_HEADER, wordsOfKind(row.kind));
  const res = await stub.fetch(fwd);
  if (res.status === 410) return isPage(forward) ? notFound(forward) : json({ error: "This queue doesn't exist" }, 404);
  // A Free counter passing its 300 tickets a day: customers keep getting numbers; the day is recorded for admins
  // after the reply, and a failed write never touches the customer's ticket (it's only logged).
  const allowance = access?.limits.softTicketsPerDay ?? null;
  if (forward === "/api/join" && res.ok && allowance !== null) {
    const d = (await res.clone().json()) as { num?: number };
    if (passedAllowance(d.num ?? 0, allowance)) {
      const write = recordPassed(env.DB, row.workspace_id, row.id, manilaDay(Date.now()))
        .catch((e) => console.error("ticket allowance: couldn't record the day", row.id, e instanceof Error ? e.message : e));
      if (ctx) ctx.waitUntil(write); else await write;
    }
  }
  // Keep the dashboard's queue name in step with the name customers see.
  if (forward === "/api/settings" && res.ok) {
    const d = (await res.clone().json()) as { settings?: { queueName?: string } };
    const name = d.settings?.queueName;
    if (name && name !== row.name) await renameQueue(env.DB, row.id, name);
  }
  return res;
}
