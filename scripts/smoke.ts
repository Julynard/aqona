// End-to-end check against a running local server. Start `npm run dev` first, then:
//   npm run smoke                      (default http://127.0.0.1:8787)
//   npm run smoke -- http://host:port
// It signs up throwaway accounts with email codes read from the LOCAL database, so it only works
// against `wrangler dev` (EMAIL_MODE=console). Never point it at the live site.
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { devLogin } from "./dev-login.ts";
import { localExec, localRows } from "./local-db.ts";

interface TicketJson { id: string; num: number; name: string; status: string }
interface StateJson { type: "state"; tickets: { id: string; num: number; online: boolean }[] }
interface StatusJson { status: string }
interface StatusMsg { type: "status"; status: string; place: number | null; waitMin: number | null; claimLeftMs: number | null }
type Msg = StateJson | StatusMsg;

const B = process.argv[2] ?? "http://127.0.0.1:8787";
// Set once the owner has signed up: the queue's address and the owner's session cookie.
let Q = "";
let COOKIE = "";
let fails = 0;
let passes = 0;
function check(name: string, cond: boolean, extra = ""): void {
  if (cond) passes++;
  else fails++;
  console.log((cond ? "PASS " : "FAIL ") + name + (cond ? "" : " " + extra));
}
// "Take a number" is rate-limited per IP and needs a Turnstile token. Each call here looks like a different
// phone (its own CF-Connecting-IP) with the dummy token that Cloudflare's always-pass test secret accepts.
const TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
let phoneN = 0;
const asPhone = (): Record<string, string> => ({ "CF-Connecting-IP": `10.0.${phoneN >> 8 & 255}.${phoneN++ & 255}`, "x-captcha-response": TOKEN });
// Queue calls (paths inside the queue, e.g. "/api/join"), made as the owner.
const post = (p: string, body?: unknown, headers: Record<string, string> = asPhone()): Promise<Response> =>
  fetch(B + Q + p, { method: "POST", headers: { "Content-Type": "application/json", Cookie: COOKIE, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const getJson = async <T>(p: string): Promise<T> => (await (await fetch(B + Q + p, { headers: { Cookie: COOKIE } })).json()) as T;
const postJson = async <T>(p: string, body?: unknown): Promise<T> => (await (await post(p, body)).json()) as T;
const pageText = async (p: string): Promise<string> => (await fetch(B + Q + p, { headers: { Cookie: COOKIE } })).text();
// Site calls (full paths), with a given cookie (or none).
const site = (p: string, cookie = "", init: RequestInit = {}): Promise<Response> =>
  fetch(B + p, { redirect: "manual", ...init, headers: { "Content-Type": "application/json", Origin: B, ...(cookie ? { Cookie: cookie } : {}), ...(init.headers as Record<string, string> | undefined) } });
// The page's own inline scripts (they carry the response's nonce; scripts loaded by URL and data blocks are skipped).
// Inline scripts, module ones too (their import lines are dropped so new Function can parse the rest).
const scripts = (html: string): string => [...html.matchAll(/<script(?![^>]*\ssrc=)(?![^>]*\stype="(?!module")[^"]*")(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
  .map((m) => m[1]!.replace(/^import [^\n]*;$/gm, "")).join("\n");
function parses(js: string): boolean {
  try { new Function(js); return true; } catch { return false; }
}

class Socket {
  ws: WebSocket;
  msgs: Msg[] = [];
  waiters: ((m: Msg) => boolean)[] = [];
  opened: Promise<void>;
  closed: Promise<number>;
  constructor(path: string, cookie = COOKIE) {
    // Node's WebSocket accepts extra headers (the session cookie for the staff connection).
    this.ws = new WebSocket(B.replace(/^http/, "ws") + Q + path, { headers: cookie ? { Cookie: cookie } : {} } as unknown as string[]);
    this.ws.addEventListener("message", (e: MessageEvent) => {
      const d = JSON.parse(String(e.data)) as Msg;
      this.msgs.push(d);
      this.waiters = this.waiters.filter((w) => !w(d));
    });
    this.opened = new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("socket error")));
    });
    this.closed = new Promise<number>((res) => this.ws.addEventListener("close", (e: CloseEvent) => res(e.code)));
  }
  next<T extends Msg>(pred: (m: Msg) => boolean, ms = 3000): Promise<T> {
    return new Promise((res, rej) => {
      const found = this.msgs.find(pred);
      if (found) { this.msgs.splice(this.msgs.indexOf(found), 1); res(found as T); return; }
      const timer = setTimeout(() => rej(new Error("timeout waiting for message")), ms);
      this.waiters.push((d) => {
        if (!pred(d)) return false;
        clearTimeout(timer);
        this.msgs.splice(this.msgs.indexOf(d), 1);
        res(d as T);
        return true;
      });
    });
  }
  close(): void { this.ws.close(); }
}
const isState = (m: Msg): m is StateJson => m.type === "state";
const isStatus = (status?: string) => (m: Msg): boolean => m.type === "status" && (status === undefined || m.status === status);

// ---------- public site, old addresses ----------
for (const p of ["/", "/login", "/privacy", "/about", "/sw.js", "/icon.svg", "/manifest.json"]) {
  const r = await site(p);
  check(`GET ${p} -> 200`, r.status === 200, String(r.status));
}
const health = await site("/healthz");
check("healthz -> 200, database and queue object up", health.status === 200 && JSON.stringify(await health.json()) === '{"ok":true,"db":true,"queue":true}');
check("unknown path -> 404", (await site("/nope")).status === 404);
// ---------- search engines ----------
for (const p of ["/robots.txt", "/sitemap.xml"]) check(`GET ${p} -> 200`, (await site(p)).status === 200);
check("Bing verification file served", (await (await site("/BingSiteAuth.xml")).text()).includes("<user>91668FEE5F03EBAA76B85F6A51317AD1</user>"));
check("Google verification file served", (await (await site("/google6c36e82202683811.html")).text()) === "google-site-verification: google6c36e82202683811.html");
const llms = await site("/llms.txt");
check("llms.txt -> 200, starts with # Aqona", llms.status === 200 && (await llms.text()).startsWith("# Aqona"));
const og = await site("/og.png");
check("og.png -> 200 image/png", og.status === 200 && og.headers.get("Content-Type") === "image/png");
for (const p of ["/badge.png", "/icon-192.png"]) {
  const r = await site(p);
  check(`${p} -> 200 image/png (lock-screen alert picture)`, r.status === 200 && r.headers.get("Content-Type") === "image/png");
}
const homePage = await (await site("/")).text();
check("home page: canonical URL filled", homePage.includes(`<link rel="canonical" href="${B}/">`));
check("home page: no unfilled placeholders", !homePage.includes("__ORIGIN__") && !homePage.includes("__JSONLD__"));
const ld = homePage.match(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? "";
check("home page: structured data parses", (() => { try { JSON.parse(ld); return true; } catch { return false; } })());
check("sitemap lists the privacy notice", (await (await site("/sitemap.xml")).text()).includes(B + "/privacy"));
for (const p of ["/login", "/q/does-not-exist-zz"]) check(`${p} is noindex`, (await site(p)).headers.get("X-Robots-Tag") === "noindex");
for (const p of ["/", "/about", "/privacy"]) check(`${p} may be indexed`, (await site(p)).headers.get("X-Robots-Tag") === null);
check("unknown queue -> 404", (await site("/q/does-not-exist-zz")).status === 404);
{
  // The not-found page: customer words for a customer's link, a way to the dashboard for a staff link.
  const cust = await (await site("/q/does-not-exist-zz")).text();
  const staff = await site("/q/does-not-exist-zz/staff");
  const staffText = await staff.text();
  check("unknown queue: the customer not-found page", cust.includes("We can't find this queue.") && cust.includes('const MODE = "customer"'));
  check("unknown queue's staff page: 404 with a link to the dashboard", staff.status === 404 && staffText.includes('const MODE = "staff"') && staffText.includes('href="/app"'));
}
check("dashboard needs log-in", (await site("/app")).headers.get("location") === "/login?next=/app");
check("old staff page -> log-in", (await site("/staff")).headers.get("location") === "/login");
check("old join page -> home", (await site("/join")).headers.get("location") === "/");
check("old ticket page -> home", (await site("/t/abc123abc123")).headers.get("location") === "/");
check("old queue API is gone", (await site("/api/state")).status === 404);

// ---------- sign up two shops ----------
const run = Date.now().toString(36);

// A fake PayMongo for the dev server (PAYMONGO_API_URL=http://127.0.0.1:8799 with any sk_test_ key): records every
// call; any subscription whose id contains "down" answers 500, as if PayMongo were down.
const pmCalls: string[] = [];
const fakePayMongo = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    const path = req.url ?? "", id = path.split("/")[3] ?? "";
    pmCalls.push(`${req.method} ${path}`);
    const reply = (status: number, data?: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(status < 300 ? { data } : { errors: [{ code: status === 404 ? "resource_not_found" : "server_error", detail: "smoke" }] }));
    };
    if (path.includes("down")) return reply(500);
    if (path.includes("gone")) { req.socket.destroy(); return; } // no reply at all
    // A renewal PayMongo charged whose notice never reached us.
    if (req.method === "GET" && path.includes("late")) return reply(200, { id, attributes: { status: "active", latest_invoice: { id: "inv_" + id, status: "paid", amount: 29900, updated_at: Math.floor(Date.now() / 1000) } } });
    if (req.method === "POST" && path === "/v1/subscriptions/plans") return reply(200, { id: "plan_smoke_" + pmCalls.length });
    if (req.method === "POST" && path.endsWith("/cancel")) return reply(200, { id, attributes: { status: "cancelled" } });
    if (req.method === "PUT" && path.endsWith("/plan")) return reply(200, { id, attributes: { status: "active" } });
    // Checkouts: "dropped" ones PayMongo gave up on (24 hours unpaid), "waiting" ones still payable.
    if (req.method === "GET" && path.includes("dropped")) return reply(200, { id, attributes: { status: "incomplete_cancelled" } });
    if (req.method === "GET" && path.includes("waiting")) return reply(200, { id, attributes: { status: "incomplete" } });
    if (req.method === "GET" && path.startsWith("/v1/subscriptions/")) return reply(200, { id, attributes: { status: "active" } });
    reply(404);
  });
});
await new Promise<void>((ok) => fakePayMongo.listen(8799, "127.0.0.1", ok));
const cookieA = await devLogin(`smoke-a-${run}@example.com`, B);
const cookieB = await devLogin(`smoke-b-${run}@example.com`, B);
check("email-code sign-in gives a session", !!cookieA && !!cookieB);
const meEmpty = await (await site("/api/app/me", cookieA)).json() as { workspaces: unknown[] };
check("a new account has no workspace yet", meEmpty.workspaces.length === 0);
const badKind = await site("/api/app/onboard", cookieA, { method: "POST", body: JSON.stringify({ businessName: `Smoke Shop ${run}`, kind: "nope" }) });
check("onboarding with an unknown kind of place is refused (400), nothing made", badKind.status === 400 &&
  ((await (await site("/api/app/me", cookieA)).json()) as { workspaces: unknown[] }).workspaces.length === 0, String(badKind.status));
const badWifi = await site("/api/app/onboard", cookieA, { method: "POST", body: JSON.stringify({ businessName: `Smoke Shop ${run}`, wifi: { ssid: "Guest", pass: "short" } }) });
check("onboarding with a too-short Wi-Fi password is refused (400)", badWifi.status === 400, String(badWifi.status));
const onboardA = await (await site("/api/app/onboard", cookieA, { method: "POST", body: JSON.stringify({ businessName: `Smoke Shop ${run}` }) })).json() as { slug: string; workspaceId: string };
check("Start free creates a workspace and its queue", /^smoke-shop-/.test(onboardA.slug ?? ""), JSON.stringify(onboardA));
await site("/api/app/onboard", cookieB, { method: "POST", body: JSON.stringify({ businessName: `Other Shop ${run}`, kind: "clinic" }) });
Q = `/q/${onboardA.slug}`;
COOKIE = cookieA;
check("no Wi-Fi at onboarding: the poster has no Wi-Fi box data", (await pageText("/qr")).includes("const WIFI = null;"));
// One QR for the whole place (D8 part 2b): with one counter there's nothing to pick, and no list on the print kit.
const one = await site(Q + "/pick", "", { redirect: "manual" });
check("pick page with one counter goes straight to its take-a-number page", one.status === 302 && one.headers.get("Location") === Q, `${one.status} ${one.headers.get("Location")}`);
check("the print kit has no all-counters QR with one counter", (await pageText("/qr")).includes("const COUNTERS = 1;"));
const signedInHome = await (await site("/", cookieA)).text();
check("signed-in home page: placeholders filled", signedInHome.includes("Open dashboard") && !signedInHome.includes("__ORIGIN__"));
check("Account: changing your own name", ((await (await site("/api/app/name", cookieA, { method: "POST", body: JSON.stringify({ name: " Ana " }) })).json()) as { name?: string }).name === "Ana" &&
  ((await (await site("/api/app/me", cookieA)).json()) as { user: { name: string } }).user.name === "Ana");
check("Account: an empty name is refused (400)", (await site("/api/app/name", cookieA, { method: "POST", body: JSON.stringify({ name: "  " }) })).status === 400);
check("onboarding twice is refused", (await site("/api/app/onboard", cookieA, { method: "POST", body: JSON.stringify({ businessName: "Again" }) })).status === 409);
const second = await site("/api/app/queues", cookieA, { method: "POST", body: JSON.stringify({ workspaceId: onboardA.workspaceId, name: "Counter 2" }) });
check("Free plan: a second queue needs an upgrade (402)", second.status === 402, String(second.status));
check("Better Auth's own create-organization is switched off", (await site("/api/auth/organization/create", cookieA, { method: "POST", body: JSON.stringify({ name: "x", slug: `x-${run}` }) })).status === 404);

// ---------- who may do what ----------
check("customer join page is public", (await site(Q)).status === 200);
check("logged-out staff page -> log-in", (await site(Q + "/staff")).headers.get("location") === "/login?next=" + encodeURIComponent(Q + "/staff"));
check("logged-out staff list -> 401", (await site(Q + "/api/state")).status === 401);
check("logged-out notify -> 401", (await site(Q + "/api/buzz/abc123abc123", "", { method: "POST" })).status === 401);
check("logged-out poster -> log-in", (await site(Q + "/qr")).status === 302);
check("another shop's owner can't open the staff page (403)", (await site(Q + "/staff", cookieB)).status === 403);
check("another shop's owner can't notify (403)", (await site(Q + "/api/buzz/abc123abc123", cookieB, { method: "POST" })).status === 403);
check("internal queue routes are not reachable from outside", (await site(Q + "/internal/wipe", cookieA, { method: "POST" })).status === 404);
const anonStaff = new Socket("/ws/staff", "");
check("logged-out staff live connection is refused", await anonStaff.opened.then(() => false, () => true));
check("owner opens the staff page", (await site(Q + "/staff", cookieA)).status === 200);
check("owner's staff page shows Team and Settings", (await (await site(Q + "/staff", cookieA)).text()).includes("const CAN_MANAGE = true;"));
const homeOut = await (await site("/")).text();
check("logged-out home shows Log in and Start free", homeOut.includes('href="/login"') && homeOut.includes('href="/start"'));
const homeIn = await (await site("/", cookieA)).text();
check("signed-in home hides Log in and Start free", !homeIn.includes('href="/login"') && !homeIn.includes('href="/start"') && homeIn.includes("Open dashboard"));
check("signed-in Start free -> dashboard", (await site("/start", cookieA)).headers.get("location") === "/app");
check("logged-out Start free -> sign-in page", (await site("/start")).headers.get("location") === "/login");
check("another shop's owner can't change settings (403)", (await site(Q + "/api/settings", cookieB, { method: "POST", body: "{}" })).status === 403);

const noToken = await post("/api/join", {}, { "CF-Connecting-IP": "10.9.9.1" });
check("join without a Turnstile token -> 403 check", noToken.status === 403 && ((await noToken.json()) as { error: string }).error === "check");
const sameIp = { "CF-Connecting-IP": "10.9.9.2", "x-captcha-response": TOKEN };
const burst: number[] = [];
// The local limit counts per clock minute: a rush across two minutes would get two allowances, so start early in one.
if (Date.now() % 60_000 > 30_000) await new Promise((r) => setTimeout(r, 60_500 - Date.now() % 60_000));
// Ten at a time, like a real rush (each join also asks Cloudflare's Turnstile, so one by one takes minutes).
for (let i = 0; i < 6; i++) burst.push(...await Promise.all(Array.from({ length: 10 }, async (_, n) => (await post("/api/join", { key: "b".repeat(31) + n }, sameIp)).status)));
burst.push((await post("/api/join", {}, sameIp)).status);
const busy = await post("/api/join", {}, sameIp);
check("a rush of 60 customers on one Wi-Fi all get a number", burst.slice(0, 60).every((s) => s === 200), burst.join(","));
check("61+ joins a minute from one IP -> 429 busy", busy.status === 429 && ((await busy.json()) as { error: string }).error === "busy", burst.join(","));

// ---------- team: invites (B owns "Other Shop" and joins A's shop as staff) ----------
const WS = onboardA.workspaceId;
const emailB = `smoke-b-${run}@example.com`;
const invite = (cookie: string, email: string) => site("/api/app/invites", cookie, { method: "POST", body: JSON.stringify({ workspaceId: WS, email }) });
check("Better Auth's own invite-member is switched off", (await site("/api/auth/organization/invite-member", cookieA, { method: "POST", body: JSON.stringify({ email: emailB, role: "member", organizationId: WS }) })).status === 404);
check("someone else's owner can't see the team (403)", (await site("/api/app/team?workspaceId=" + WS, cookieB)).status === 403);
check("someone else's owner can't invite (403)", (await invite(cookieB, "x@example.com")).status === 403);
check("invite: not an email -> 400", (await invite(cookieA, "bea@")).status === 400);
check("invite: your own email -> 400", (await invite(cookieA, `smoke-a-${run}@example.com`)).status === 400);
const inv1 = await (await invite(cookieA, emailB.toUpperCase())).json() as { id: string; email: string; link: string };
check("owner invites by email (stored lower-case, link returned)", inv1.email === emailB && /\/invite\/[a-f0-9]{24}$/.test(inv1.link ?? ""), JSON.stringify(inv1));
check("invite: same email again -> 400", (await invite(cookieA, emailB)).status === 400);
const invPage = await (await site("/invite/" + inv1.id)).text();
check("invite page opens logged out and names the shop", invPage.includes(`Smoke Shop ${run}`) && invPage.includes('"state":"ok"'));
check("invite page scripts parse", parses(scripts(invPage)));
const meB0 = await (await site("/api/app/me", cookieB)).json() as { invites: { id: string; shop: string }[] };
check("the invited person sees the invite on their dashboard", meB0.invites?.some((i) => i.id === inv1.id));
check("someone else can't accept B's invite", (await site(`/api/app/invites/${inv1.id}/accept`, cookieA, { method: "POST", body: "{}" })).status === 400);
const acc = await (await site(`/api/app/invites/${inv1.id}/accept`, cookieB, { method: "POST", body: "{}" })).json() as { slug: string };
check("B accepts and gets A's counter", acc.slug === onboardA.slug, JSON.stringify(acc));
check("accepting twice is harmless", (await site(`/api/app/invites/${inv1.id}/accept`, cookieB, { method: "POST", body: "{}" })).ok);
const meB = await (await site("/api/app/me", cookieB)).json() as { workspaces: { id: string; role: string }[] };
check("B is owner of one shop and staff at another", meB.workspaces.length === 2 && meB.workspaces.some((w) => w.id === WS && w.role === "member") && meB.workspaces.some((w) => w.role === "owner"));
check("staff opens A's counter page", (await site(Q + "/staff", cookieB)).status === 200);
check("staff can notify on A's counter", (await site(Q + "/api/buzz/abc123abc123", cookieB, { method: "POST" })).status !== 403);
check("staff still can't change settings (403)", (await site(Q + "/api/settings", cookieB, { method: "POST", body: "{}" })).status === 403);
check("staff can't see the team (403)", (await site("/api/app/team?workspaceId=" + WS, cookieB)).status === 403);
check("used invite page says so", (await (await site("/invite/" + inv1.id)).text()).includes('"state":"used"'));
const inv2 = await (await invite(cookieA, `smoke-x-${run}@example.com`)).json() as { id: string };
check("Free: owner + 1 staff + 1 invite fills the team -> 402", (await invite(cookieA, `smoke-y-${run}@example.com`)).status === 402);
const team = await (await site("/api/app/team?workspaceId=" + WS, cookieA)).json() as { members: { userId: string; role: string; email: string }[]; invites: { id: string }[]; seatsLeft: number };
check("team lists owner, staff and the open invite", team.members.length === 2 && team.invites.length === 1 && team.seatsLeft === 0, JSON.stringify(team));
check("owner cancels an invite", (await site(`/api/app/invites/${inv2.id}/cancel`, cookieA, { method: "POST", body: "{}" })).ok);
check("cancelled invite page says so", (await (await site("/invite/" + inv2.id)).text()).includes('"state":"canceled"'));
check("a seat is free again", ((await (await site("/api/app/team?workspaceId=" + WS, cookieA)).json()) as { seatsLeft: number }).seatsLeft === 1);
const bId = team.members.find((m) => m.email === emailB)!.userId;
check("owner can't remove themselves", (await site("/api/app/members/remove", cookieA, { method: "POST", body: JSON.stringify({ workspaceId: WS, userId: team.members.find((m) => m.role === "owner")!.userId }) })).status === 400);
check("owner removes B from the team", (await site("/api/app/members/remove", cookieA, { method: "POST", body: JSON.stringify({ workspaceId: WS, userId: bId }) })).ok);
check("removed staff can't open the counter page (403)", (await site(Q + "/staff", cookieB)).status === 403);

// ---------- display screen (public, numbers only) ----------
check("display page opens logged out", (await site(Q + "/display")).status === 200);
check("display page scripts parse", parses(scripts(await (await site(Q + "/display")).text())));
check("display API is GET only", (await site(Q + "/api/display", "", { method: "POST" })).status === 404);
const tv = new Socket("/ws/display", "");
await tv.opened;
const tvFirst = await tv.next<Msg>((m) => (m as unknown as { type: string }).type === "display") as unknown as { calling: number[]; preparing: number[] };
check("display socket sends the current view", Array.isArray(tvFirst.calling) && Array.isArray(tvFirst.preparing));
const zed = await (await fetch(B + Q + "/api/join", { method: "POST", headers: { "Content-Type": "application/json", ...asPhone() }, body: JSON.stringify({ name: "Zed Secret", key: "z".repeat(32) }) })).json() as TicketJson;
const afterJoin = await tv.next<Msg>((m) => (m as unknown as { type: string; preparing?: number[] }).type === "display" && !!(m as unknown as { preparing: number[] }).preparing?.includes(zed.num)) as unknown as { preparing: number[] };
check("a new ticket shows under Preparing", afterJoin.preparing.includes(zed.num));
const dj = await (await site(Q + "/api/display")).text();
check("display never shows names", !dj.includes("Zed Secret") && dj.includes('"type":"display"'));
check("only the owner changes display settings (403)", (await site(Q + "/api/settings", cookieB, { method: "POST", body: JSON.stringify({ displayNames: true }) })).status === 403);
check("owner switches first names on for the display", (await post("/api/settings", { displayNames: true })).ok);
const djn = await (await fetch(B + Q + "/api/display")).text();
check("display shows first names only, never the full name", djn.includes('"Zed"') && !djn.includes("Secret"), djn.slice(0, 200));
check("owner turns the display off", (await post("/api/settings", { displayOn: false, displayNames: false })).ok);
const djo = await (await fetch(B + Q + "/api/display")).json() as { off: boolean; calling: number[]; preparing: number[] };
check("a turned-off display shows no numbers", djo.off === true && djo.calling.length === 0 && djo.preparing.length === 0);
check("owner turns the display back on", (await post("/api/settings", { displayOn: true })).ok);
// ---------- free Wi-Fi ----------
check("Wi-Fi needs a password of 8+ characters", (await post("/api/settings", { wifiOn: true, wifiSsid: "Guest", wifiPass: "short" })).status === 400);
check("owner turns on free Wi-Fi", (await post("/api/settings", { wifiOn: true, wifiSsid: "Smoke-Guest", wifiPass: "milktea123", wifiStable: true })).ok);
const dw = await (await fetch(B + Q + "/api/display")).json() as { wifi?: { qr: string } };
check("display shows the Wi-Fi QR", dw.wifi?.qr === "WIFI:T:WPA;S:Smoke-Guest;P:milktea123;;");
check("poster shows the Wi-Fi QR", (await pageText("/qr")).includes("WIFI:T:WPA;S:Smoke-Guest"));
check("the join page never shows the Wi-Fi password", !(await pageText("")).includes("milktea123"));
check("password that changes: display only, not the printed poster", (await post("/api/settings", { wifiStable: false })).ok && !(await pageText("/qr")).includes("Smoke-Guest") && !!((await (await fetch(B + Q + "/api/display")).json()) as { wifi?: unknown }).wifi);
check("owner turns free Wi-Fi off", (await post("/api/settings", { wifiOn: false })).ok && !((await (await fetch(B + Q + "/api/display")).json()) as { wifi?: unknown }).wifi);
await post("/api/buzz/" + zed.id);
const afterBuzz = await tv.next<Msg>((m) => !!(m as unknown as { calling?: number[] }).calling?.includes(zed.num)) as unknown as { calling: number[] };
check("Notify moves the number to Now calling (live)", afterBuzz.calling[0] === zed.num);
await post("/api/done/" + zed.id);
tv.close();

// ---------- security ----------
const home = await site("/");
const tvPage = await site(Q + "/display");
check("display screen can be framed (TV signage)", tvPage.headers.get("X-Frame-Options") === null && !/frame-ancestors/.test(tvPage.headers.get("Content-Security-Policy") ?? ""));
check("pages send security headers", home.headers.get("X-Frame-Options") === "DENY" && /frame-ancestors 'none'/.test(home.headers.get("Content-Security-Policy") ?? "") && home.headers.get("X-Content-Type-Options") === "nosniff");
const otherSite = { Origin: "https://evil.example" };
check("staff action from another site -> 403", (await post("/api/buzz/" + zed.id, undefined, { ...asPhone(), ...otherSite })).status === 403);
check("dashboard change from another site -> 403", (await site("/api/app/queues", COOKIE, { method: "POST", headers: otherSite, body: JSON.stringify({ workspaceId: "x", name: "x" }) })).status === 403);
check("staff action from our own page still works", (await post("/api/done/" + zed.id, undefined, { ...asPhone(), Origin: B })).ok);
check("live connection for a ticket that isn't in the queue is refused", await new Socket("/ws/t/000000000000", "").opened.then(() => false, () => true));
check("push address outside the browsers' push services is refused", !(await postJson<{ ok: boolean }>("/api/subscribe/" + zed.id, { endpoint: "https://evil.example/x", keys: { p256dh: "x", auth: "y" } })).ok);

// ---------- priority lane (seniors, PWDs, pregnant): off by default, then ahead of the regular line ----------
{
  type Pri = TicketJson & { priority: boolean };
  type View = { place: number | null; priority: boolean };
  check("priority lane is off by default: a ticked box is ignored", (await postJson<Pri>("/api/join", { name: "Lola", priority: true })).priority === false);
  check("the join page isn't told about it while off", !(await pageText("")).includes('"priorityOn":true'));
  check("owner turns the priority lane on", (await post("/api/settings", { priorityOn: true })).ok);
  check("...and the join page offers it", (await pageText("")).includes('"priorityOn":true'));
  const reg = await postJson<Pri>("/api/join", { name: "Reg" });
  const pri = await postJson<Pri>("/api/join", { name: "Lolo", priority: true });
  const placeOf = async (id: string) => (await getJson<View>("/api/status/" + id));
  check("a priority customer is first in line", pri.priority === true && (await placeOf(pri.id)).place === 1 && (await placeOf(pri.id)).priority === true);
  check("...ahead of a regular customer who came earlier", ((await placeOf(reg.id)).place ?? 0) > 1);
  check("the display lists the priority number first, marked", await (async () => { const d = (await (await fetch(B + Q + "/api/display")).json()) as { preparing: number[]; priority?: number[] }; return d.preparing[0] === pri.num && !!d.priority?.includes(pri.num); })());
  check("a customer can't change a ticket's lane (signed out -> refused)", !(await fetch(B + Q + "/api/priority/" + pri.id, { method: "POST", headers: { "Content-Type": "application/json", Origin: B }, body: JSON.stringify({ on: false }) })).ok);
  check("staff take priority off", (await postJson<{ changed: boolean }>("/api/priority/" + pri.id, { on: false })).changed === true);
  check("...and the ticket goes back to number order", (await placeOf(pri.id)).priority === false && ((await placeOf(pri.id)).place ?? 0) > ((await placeOf(reg.id)).place ?? 0));
  check("a bad lane change is refused (400)", (await post("/api/priority/" + pri.id, { on: "yes" })).status === 400);
  check("owner turns the priority lane off", (await post("/api/settings", { priorityOn: false })).ok);
}

check("manual reset", (await post("/api/reset")).ok);

const joins = await Promise.all(Array.from({ length: 20 }, (_, i) => postJson<TicketJson>("/api/join", { name: "C" + i })));
const nums = joins.map((t) => t.num).sort((a, b) => a - b);
check("20 parallel joins get numbers 1..20, no duplicates", nums.join(",") === Array.from({ length: 20 }, (_, i) => i + 1).join(","), nums.join(","));

const key = "c".repeat(32);
const [d1, d2] = await Promise.all([postJson<TicketJson>("/api/join", { key }), postJson<TicketJson>("/api/join", { key })]);
check("same join key twice in parallel -> one ticket", d1!.id === d2!.id && d1!.num === 21, JSON.stringify([d1, d2]));
check("bad JSON body -> 400", (await fetch(B + Q + "/api/join", { method: "POST", headers: asPhone(), body: "{nope" })).status === 400);

const byNum = (n: number): TicketJson => joins.find((t) => t.num === n)!;
const t1 = byNum(1), t2 = byNum(2), t3 = byNum(3);

const staff = new Socket("/ws/staff");
await staff.opened;
const first = await staff.next<StateJson>(isState);
check("staff socket gets the list on connect", first.tickets.length === 21);
const cust = new Socket("/ws/t/" + t1.id);
await cust.opened;
const firstStatus = await cust.next<StatusMsg>(isStatus());
check("customer socket gets status and place on connect", firstStatus.status === "waiting" && firstStatus.place === 1, JSON.stringify(firstStatus));
const cust4 = new Socket("/ws/t/" + byNum(4).id);
await cust4.opened;
check("4th ticket is 4th in line", (await cust4.next<StatusMsg>(isStatus())).place === 4);
await staff.next((m) => isState(m) && !!m.tickets.find((t) => t.id === t1.id)?.online);
check("staff sees the customer's page as open", true);

await post("/api/buzz/" + t1.id);
const buzzed = await cust.next<StatusMsg>(isStatus("buzzing"));
check("notify reaches the customer live with a 5-minute claim timer",
  buzzed.claimLeftMs != null && buzzed.claimLeftMs > 4.9 * 60_000 && buzzed.claimLeftMs <= 5 * 60_000, JSON.stringify(buzzed));
check("everyone behind moves up live", (await cust4.next<StatusMsg>((m) => isStatus("waiting")(m) && (m as StatusMsg).place === 3)).place === 3);
cust4.close();
await post("/api/done/" + t1.id);
check("done reaches the customer live", (await cust.next<StatusMsg>(isStatus("done"))).status === "done");
const lateAck = await postJson<{ ok: boolean; status: string }>("/api/ack/" + t1.id);
check("late 'OK, coming' after done is refused", lateAck.ok === false && lateAck.status === "done", JSON.stringify(lateAck));
check("status stays done", (await getJson<StatusJson>("/api/status/" + t1.id)).status === "done");
cust.close();

const page1 = await pageText("/t/" + t1.id);
check("ticket page has the ticket", page1.includes(`"id":"${t1.id}"`) && page1.includes(`${Q}/manifest/${t1.id}.json`));
check("ticket page remembers the ticket per queue", page1.includes(`const BASE = "${Q}"`) && page1.includes("'buzzerTicket:' + BASE.split('/').pop()"));
const mf = (await getJson<{ start_url: string; scope: string }>(`/manifest/${t1.id}.json`));
check("home-screen app opens this queue's ticket", mf.start_url === `${Q}/t/${t1.id}` && mf.scope === `${Q}/`, JSON.stringify(mf));

await post("/api/remove/" + t2.id);
check("removed ticket reports gone", (await getJson<StatusJson>("/api/status/" + t2.id)).status === "gone");
check("removed ticket page shows a notice", (await pageText("/t/" + t2.id)).includes("no longer in the queue"));
check("unknown ticket action is a no-op", (await postJson<{ ok: boolean }>("/api/buzz/" + "0".repeat(12))).ok === false);

const evil = await postJson<TicketJson>("/api/join", { name: "</script><b>x" });
const evilPage = await pageText("/t/" + evil.id);
check("name can't break out of the page script", !evilPage.includes("</script><b>x") && evilPage.includes("\\u003c/script>"));
const dollar = await postJson<TicketJson>("/api/join", { name: "a$'b$&c" });
const dollarPage = await pageText("/t/" + dollar.id);
check("a name with $' or $& doesn't break the ticket page", parses(scripts(dollarPage)) && dollarPage.includes("a$'b$&c"));
for (const p of ["/staff", "/qr", "", "/t/" + dollar.id]) check(`page scripts parse: ${p || "join"}`, parses(scripts(await pageText(p))));
for (const p of ["/", "/login", "/app"]) check(`page scripts parse: ${p}`, parses(scripts(await (await site(p, cookieA)).text())));
const sneaky = await postJson<TicketJson>("/api/join", { name: "__VIEW____VAPID__" });
const sneakyPage = await pageText("/t/" + sneaky.id);
check("a name that looks like a placeholder stays a name", parses(scripts(sneakyPage)) && sneakyPage.includes('"name":"__VIEW____VAPID__"') && !sneakyPage.includes("'__VAPID__'"));

const evilQueue = "</script><b>x $' $& __NOTICE__ __JOIN__ · Counter";
check("queue name saves", (await postJson<{ ok: boolean }>("/api/settings", { queueName: evilQueue })).ok === true);
for (const p of ["", "/t/" + dollar.id]) {
  const page = await pageText(p);
  check(`queue name can't break out of the page script: ${p}`, !page.includes("</script><b>x") && parses(scripts(page)) && page.includes("$' $& __NOTICE__"));
}
const poster = await pageText("/qr");
check("poster shows the queue name as text", poster.includes("&lt;/script&gt;&lt;b&gt;x $&#39; $&amp; __NOTICE__ __JOIN__") && parses(scripts(poster)));
check("bad claim time refused", (await post("/api/settings", { claimMinutes: 0 })).status === 400);
check("queue name cleared", (await postJson<{ ok: boolean }>("/api/settings", { queueName: "" })).ok === true);
check("service worker parses", parses(await (await site("/sw.js")).text()));

const c3 = new Socket("/ws/t/" + t3.id);
await c3.opened;
await c3.next(isStatus());
await post("/api/reset");
check("reset tells waiting phones", (await c3.next<StatusMsg>(isStatus("reset"))).status === "reset");
check("reset closes their connection", (await c3.closed) === 1000);
check("old ticket reports reset", (await getJson<StatusJson>("/api/status/" + t3.id)).status === "reset");
check("old ticket page explains the reset", (await pageText("/t/" + t3.id)).includes("reset for a new day"));
check("numbering restarts at 1", (await postJson<TicketJson>("/api/join", {})).num === 1);
const st = await staff.next<StateJson>((m) => isState(m) && m.tickets.length === 1);
check("staff list shows only the new day's ticket", st.tickets[0]?.num === 1);

check("bad reset time refused", (await post("/api/settings", { resetTime: "25:00" })).status === 400);
check("bad time zone refused", (await post("/api/settings", { timeZone: "Mars/Base" })).status === 400);
const s = await postJson<{ ok: boolean; nextResetAt: number }>("/api/settings", { autoReset: true, resetTime: "00:00", timeZone: "Asia/Manila" });
const next = new Date(s.nextResetAt);
check("default next reset is midnight Manila (16:00 UTC)", s.ok && next.getUTCHours() === 16 && next.getUTCMinutes() === 0 && s.nextResetAt > Date.now(), JSON.stringify(s));
// ---------- only people at the shop ----------
const SHOP = { shopLat: 14.5995, shopLng: 120.9842 };
check("nearby-only needs the shop's location first", (await post("/api/settings", { nearbyOnly: true })).status === 400);
check("owner turns on nearby-only with a location", (await post("/api/settings", { ...SHOP, nearbyOnly: true })).ok);
const joinPage = await pageText("");
check("join page knows the check is on, but not where the shop is", joinPage.includes('"nearbyOnly":true') && !joinPage.includes("120.9842"));
const nearErr = async (body: unknown): Promise<string> => { const r = await post("/api/join", body); return r.status + ":" + (((await r.json()) as { error?: string }).error ?? "ok"); };
check("nearby-only: no location -> 403 nearby", (await nearErr({})) === "403:nearby");
check("nearby-only: 1 km away -> 403 nearby", (await nearErr({ lat: 14.6085, lng: 120.9842, acc: 20 })) === "403:nearby");
check("nearby-only: at the shop -> joins", (await nearErr({ lat: 14.5996, lng: 120.9843, acc: 30 })) === "200:ok");
const code = (await getJson<{ joinCode: string }>("/api/state")).joinCode;
check("staff see today's 4-digit code", /^\d{4}$/.test(code), code);
check("nearby-only: today's code -> joins", (await nearErr({ code })) === "200:ok");
await post("/api/reset");
check("a new day gives a new code (old one refused)", (await getJson<{ joinCode: string }>("/api/state")).joinCode !== code && (await nearErr({ code })) === "403:nearby");
check("owner turns nearby-only off", (await post("/api/settings", { nearbyOnly: false })).ok && (await nearErr({})) === "200:ok");

staff.close();

// ---------- branding (paid plans) ----------
// A shop's plan comes from its paid periods; here they are written straight in the local database.
// setPlan("pro") adds 30 days of free Pro from now; setPlan("free") voids every period of the shop (await both).
// Customer pages keep a shop's plan, look, menu and promos for 30 s (src/shop-cache.ts). Any owner call that writes
// empties that, so one (refused: no name) follows each direct change to the database.
const localSql = async (sql: string): Promise<void> => {
  localExec(sql);
  await site("/api/app/name", cookieA, { method: "POST", body: "{}" });
};
const WS_SQL = WS.replace(/'/g, "");
// ---------- kind of place (D9): words on the owner and staff pages ----------
type KindWs = { id: string; role: string; kind: string; word: string };
const kindsOf = async (cookie: string): Promise<KindWs[]> => ((await (await site("/api/app/me", cookie)).json()) as { workspaces: KindWs[] }).workspaces;
const placeKind = (kind: unknown, cookie = cookieA, workspaceId = WS) => site("/api/app/place-kind", cookie, { method: "POST", body: JSON.stringify({ workspaceId, kind }) });
check("onboarding without a kind = Other (word: place)", (await kindsOf(cookieA)).find((w) => w.id === WS)?.word === "place");
const bOwn = (await kindsOf(cookieB)).find((w) => w.role === "owner")!;
check("onboarding with Clinic: the word is clinic", bOwn.kind === "clinic" && bOwn.word === "clinic", JSON.stringify(bOwn));
const gov = await placeKind("government");
check("owner sets Barangay or government: the word is office", gov.ok && ((await gov.json()) as { word: string }).word === "office" && (await kindsOf(cookieA)).find((w) => w.id === WS)?.kind === "government");
check("unknown kind refused (400)", (await placeKind("nope")).status === 400);
await localSql(`update "organization" set metadata = 'not json' where id = '${WS_SQL}'`);
check("a shop with no stored kind (or odd metadata) says shop", (await kindsOf(cookieA)).find((w) => w.id === WS)?.word === "shop");
check("setting a kind over odd metadata works", (await placeKind("shop")).ok && (await kindsOf(cookieA)).find((w) => w.id === WS)?.kind === "shop");
// Print kit (D8): the poster page knows the kind of place, the counter's language and the slug.
check("print kit: the page knows the kind (shop)", (await pageText("/qr")).includes('const KIND = "shop";'));
check("print kit: the page knows the kind (clinic)", (await placeKind("clinic")).ok && (await pageText("/qr")).includes('const KIND = "clinic";'));
check("print kit: language and slug", (await pageText("/qr")).includes('const LANG = "en";') && (await pageText("/qr")).includes(`const SLUG = "${Q.slice(3)}";`));
// The ticket page's words follow the kind too: turn words for a clinic, order words for a shop (at once, not after the cache).
check("ticket page: a clinic gets turn words", (await pageText("")).includes('const PLACE_WORDS = "general";'));
await placeKind("shop");
check("ticket page: a shop gets order words", (await pageText("")).includes('const PLACE_WORDS = "food";'));
const setPeriod = (startsAt: number, endsAt: number) => localSql(
  `update "plan_period" set voided_at = ${Date.now()}, voided_by = 'smoke' where workspace_id = '${WS_SQL}' and voided_at is null; ` +
  `insert into "plan_period" (id, workspace_id, plan, cycle, starts_at, ends_at, amount_php, method, recorded_by, created_at) ` +
  `values (lower(hex(randomblob(16))), '${WS_SQL}', 'pro', 'custom', ${Math.round(startsAt)}, ${Math.round(endsAt)}, 0, 'comp', 'smoke', ${Date.now()})`);
const setPlan = (plan: "pro" | "free") => plan === "pro"
  ? setPeriod(Date.now() - 60_000, Date.now() + 30 * 86_400_000)
  : localSql(`update "plan_period" set voided_at = ${Date.now()}, voided_by = 'smoke' where workspace_id = '${WS_SQL}' and voided_at is null`);
const brandPost = (body: Record<string, unknown>, cookie = cookieA) => site("/api/app/branding", cookie, { method: "POST", body: JSON.stringify({ workspaceId: WS, ...body }) });
const putLogo = (bytes: Uint8Array, type: string) => fetch(B + "/api/app/branding/logo?workspaceId=" + WS, { method: "PUT", headers: { "Content-Type": type, Origin: B, Cookie: cookieA }, body: bytes });
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
check("branding on Free -> 402", (await brandPost({ accent: "#0F766E", paper: "#D3EFEA" })).status === 402);
check("logo upload on Free -> 402", (await putLogo(PNG, "image/png")).status === 402);
check("another shop's owner can't see the branding (403)", (await site("/api/app/branding?workspaceId=" + WS, cookieB)).status === 403);
await setPlan("pro");
check("too light a main colour is refused", (await brandPost({ accent: "#FFE58A", paper: "#D3EFEA" })).status === 400);
check("a broken colour is refused", (await brandPost({ accent: "#0F766E;}", paper: "#D3EFEA" })).status === 400);
check("owner saves branding on Pro", (await brandPost({ accent: "#0F766E", paper: "#D3EFEA" })).ok);
check("customer page uses the shop's colours", (await pageText("")).includes("--accent:#0F766E;--paper:#D3EFEA"));
const brandedTicket = await postJson<TicketJson>("/api/join", {});
check("a customer's ticket page uses the shop's colours", (await pageText("/t/" + brandedTicket.id)).includes("--accent:#0F766E;--paper:#D3EFEA"));
check("display screen uses the shop's colours", (await pageText("/display")).includes("--accent:#0F766E"));
check("poster uses the shop's colours", (await pageText("/qr")).includes("--accent:#0F766E"));
check("SVG logo refused (415)", (await putLogo(new TextEncoder().encode("<svg/>"), "image/svg+xml")).status === 415);
check("logo over 512 KB refused (413)", (await putLogo(new Uint8Array(512 * 1024 + 1), "image/png")).status === 413);
const up = await putLogo(PNG, "image/png");
const logo = ((await up.json()) as { logo?: string }).logo ?? "";
check("owner uploads a logo", up.ok && logo.startsWith("/logo/"), logo);
const lr = await fetch(B + logo);
check("logo is served as an image, cached for good", lr.ok && lr.headers.get("Content-Type") === "image/png" && (lr.headers.get("Cache-Control") ?? "").includes("immutable"));
check("customer page shows the logo", (await pageText("")).includes(logo));
check("owner removes the logo", ((await (await brandPost({ accent: "#0F766E", paper: "#D3EFEA", removeLogo: true })).json()) as { logo: string }).logo === "");
check("removed logo is gone (404)", (await fetch(B + logo)).status === 404);
check("odd logo addresses -> 404", (await fetch(B + "/logo/../wrangler.jsonc")).status === 404 && (await fetch(B + "/logo/x")).status === 404);
await setPlan("free");
check("reports on Free -> 402", (await site("/api/app/reports?workspaceId=" + WS, cookieA)).status === 402);
await setPlan("pro");
check("another shop's owner can't see reports (403)", (await site("/api/app/reports?workspaceId=" + WS, cookieB)).status === 403);
interface ReportJson { customers: number; days: { customers: number }[]; queues: unknown[]; span: number; noShows: number }
const rep1 = await (await site("/api/app/reports?workspaceId=" + WS, cookieA)).json() as ReportJson;
check("reports: 7 days, today counted live", rep1.span === 7 && rep1.days.length === 7 && rep1.customers > 0 && rep1.days[6]!.customers === rep1.customers, JSON.stringify(rep1).slice(0, 200));
const joined = (await postJson<TicketJson>("/api/join", {}));
await post("/api/done/" + joined.id);
await post("/api/reset");
const rep2 = await (await site("/api/app/reports?workspaceId=" + WS + "&days=30", cookieA)).json() as ReportJson;
check("reports: a new day keeps the day that ended (30 days)", rep2.span === 30 && rep2.days.length === 30 && rep2.customers === rep1.customers + 1, `${rep1.customers} -> ${rep2.customers}`);
const c2 = await site("/api/app/queues", cookieA, { method: "POST", body: JSON.stringify({ workspaceId: WS, name: "Counter 2" }) });
check("Pro: a second counter can be added", c2.ok, String(c2.status));
const c2id = ((await c2.json()) as { id: string }).id;
const rep3 = await (await site("/api/app/reports?workspaceId=" + WS, cookieA)).json() as ReportJson;
check("reports list every counter for the picker", rep3.queues.length === 2);
check("reports for one counter count only that counter", ((await (await site("/api/app/reports?workspaceId=" + WS + "&queueId=" + c2id, cookieA)).json()) as ReportJson).customers === 0);
// ---------- home counter: which counter each staff member opens to ----------
interface TeamJson2 { queues: { id: string }[]; members: { userId: string; email: string; counterId: string | null }[]; invites: { id: string; email: string; counterId: string | null }[] }
const q1id = (await (await site("/api/app/me", cookieA)).json() as { workspaces: { queues: { id: string }[] }[] }).workspaces[0]!.queues[0]!.id;
check("invite to a counter that isn't this shop's -> 400", (await site("/api/app/invites", cookieA, { method: "POST", body: JSON.stringify({ workspaceId: WS, email: emailB, counterId: "nope" }) })).status === 400);
const invH = await (await site("/api/app/invites", cookieA, { method: "POST", body: JSON.stringify({ workspaceId: WS, email: emailB, counterId: c2id }) })).json() as { id: string };
const team2 = await (await site("/api/app/team?workspaceId=" + WS, cookieA)).json() as TeamJson2;
check("team lists the counters and the invite's counter", team2.queues.length === 2 && team2.invites.find((i) => i.id === invH.id)?.counterId === c2id);
check("another shop's owner can't pick counters (403)", (await site("/api/app/home-counter", cookieB, { method: "POST", body: JSON.stringify({ workspaceId: WS, inviteId: invH.id, counterId: q1id }) })).status === 403);
const acc2 = await (await site(`/api/app/invites/${invH.id}/accept`, cookieB, { method: "POST", body: "{}" })).json() as { slug: string };
const meHB = await (await site("/api/app/me", cookieB)).json() as { workspaces: { id: string; home: string | null; queues: { id: string; slug: string }[] }[] };
const wsB = meHB.workspaces.find((w) => w.id === WS)!;
check("accepting lands on the picked counter", wsB.home === c2id && acc2.slug === wsB.queues.find((q) => q.id === c2id)!.slug, JSON.stringify(acc2));
check("owner moves B to the first counter", (await site("/api/app/home-counter", cookieA, { method: "POST", body: JSON.stringify({ workspaceId: WS, userId: bId, counterId: q1id }) })).ok);
check("B now opens to the first counter", ((await (await site("/api/app/me", cookieB)).json()) as typeof meHB).workspaces.find((w) => w.id === WS)!.home === q1id);
check("staff see the place's word too", (await kindsOf(cookieB)).find((w) => w.id === WS)?.word === "shop");
check("staff can't change the kind (403)", (await placeKind("clinic", cookieB)).status === 403 && (await kindsOf(cookieA)).find((w) => w.id === WS)?.kind === "shop");
check("the owner has no home counter to pick (404)", (await site("/api/app/home-counter", cookieA, { method: "POST", body: JSON.stringify({ workspaceId: WS, userId: team2.members.find((m) => m.email !== emailB)!.userId, counterId: q1id }) })).status === 404);
// ---------- menu photos (every plan; B is staff on A's shop here) ----------
const putMenu = (bytes: Uint8Array, type = "image/png", size = "w=1&h=1", cookie = cookieA) =>
  fetch(B + "/api/app/menu/photo?workspaceId=" + WS + "&" + size, { method: "PUT", headers: { "Content-Type": type, Origin: B, Cookie: cookie }, body: bytes });
type MenuJson = { photos: { id: string; url: string; width: number; height: number }[] };
const menuOf = async (): Promise<MenuJson["photos"]> => ((await (await site("/api/app/menu?workspaceId=" + WS, cookieA)).json()) as MenuJson).photos;
const menuOrder = (ids: string[], cookie = cookieA) => site("/api/app/menu/order", cookie, { method: "PUT", body: JSON.stringify({ workspaceId: WS, ids }) });
const menuDelete = (id: string, cookie = cookieA) => site("/api/app/menu/photo/" + id + "?workspaceId=" + WS, cookie, { method: "DELETE" });
check("staff can't see the menu (403)", (await site("/api/app/menu?workspaceId=" + WS, cookieB)).status === 403);
check("staff can't add menu photos (403)", (await putMenu(PNG, "image/png", "w=1&h=1", cookieB)).status === 403);
check("staff can't reorder the menu (403)", (await menuOrder([], cookieB)).status === 403);
check("a shop with no menu: the join page has an empty menu list", (await pageText("")).includes("const MENU = [];"));
const m1 = await putMenu(PNG);
const m2 = await putMenu(PNG, "image/png", "w=2&h=3");
const menu1 = await menuOf();
check("owner adds two menu photos", m1.ok && m2.ok && menu1.length === 2 && menu1[1]!.width === 2 && menu1[1]!.height === 3, JSON.stringify(menu1));
const mr = await fetch(B + menu1[0]!.url);
check("menu photo is served as an image, cached for good", mr.ok && mr.headers.get("Content-Type") === "image/png" && (mr.headers.get("Cache-Control") ?? "").includes("immutable"));
check("customer join page lists the menu", (await pageText("")).includes(menu1[0]!.url));
check("SVG menu photo refused (415)", (await putMenu(new TextEncoder().encode("<svg/>"), "image/svg+xml")).status === 415);
check("menu photo over 700 KB refused (413)", (await putMenu(new Uint8Array(700 * 1024 + 1))).status === 413);
check("menu photo with a bad size refused (400)", (await putMenu(PNG, "image/png", "w=0&h=1")).status === 400);
check("empty menu photo refused (400)", (await putMenu(new Uint8Array(0))).status === 400);
for (let i = 0; i < 3; i++) await putMenu(PNG);
const sixth = await putMenu(PNG);
check("6th menu photo -> 409", sixth.status === 409 && ((await sixth.json()) as { error: string }).error === "Up to 5 photos.", String(sixth.status));
const menu5 = await menuOf();
check("still 5 photos after the refused one", menu5.length === 5);
for (const p of menu5.slice(2)) await menuDelete(p.id);
check("owner deletes photos back to 2", (await menuOf()).length === 2);
check("owner reorders the menu", (await menuOrder([menu1[1]!.id, menu1[0]!.id])).ok && (await menuOf())[0]!.id === menu1[1]!.id);
check("stale order -> 409", (await menuOrder([menu1[0]!.id])).status === 409);
check("deleting another shop's or a made-up photo -> 404", (await menuDelete("0123456789ab")).status === 404);
check("owner deletes a photo", (await menuDelete(menu1[0]!.id)).ok);
check("deleted menu photo is gone (404)", (await fetch(B + menu1[0]!.url)).status === 404);
check("odd menu addresses -> 404", (await fetch(B + "/menu/../wrangler.jsonc")).status === 404 && (await fetch(B + "/menu/x")).status === 404);
const MENU_URL = (await menuOf())[0]!.url; // kept for the turned-off checks below
// A gap in the order (e.g. after two deletes at once): a new photo still goes last, never beside another.
await localSql(`update "menu_photo" set position = 2 where workspace_id = '${WS_SQL}'`);
const gapPhoto = await putMenu(PNG);
const gapId = ((await gapPhoto.json()) as { photo: { id: string } }).photo.id;
const gapPos = localRows<{ position: number }>(`select position from menu_photo where id = '${gapId}'`)[0]!.position;
check("after a gap, a new menu photo goes last", gapPos === 3 && (await menuOf()).at(-1)!.id === gapId, String(gapPos));
await menuDelete(gapId);
const otherSlug = ((await (await site("/api/app/me", cookieB)).json()) as { workspaces: { id: string; queues: { slug: string }[] }[] }).workspaces.find((w) => w.id !== WS)!.queues[0]!.slug;
check("another shop's join page doesn't show this menu", !(await (await fetch(B + "/q/" + otherSlug)).text()).includes(MENU_URL));
// The live database missing migration 0011 (the 2026-11-29 outage): the customer page still opens, with no menu.
await localSql('alter table "menu_photo" rename to "menu_photo_hidden"');
const noTable = await fetch(B + Q);
await localSql('alter table "menu_photo_hidden" rename to "menu_photo"');
check("without the menu table the join page still opens, with no menu", noTable.status === 200 && (await noTable.text()).includes("const MENU = [];"), String(noTable.status));
// ---------- promos (Free 1, Pro up to 3; B is staff on A's shop here) ----------
const putPromo = (full: Blob | null, thumb: Blob | null, size = "w=2&h=3", cookie = cookieA) => {
  const fd = new FormData();
  if (full) fd.append("full", full, "full");
  if (thumb) fd.append("thumb", thumb, "thumb");
  return fetch(B + "/api/app/promos/photo?workspaceId=" + WS + "&" + size, { method: "PUT", headers: { Origin: B, Cookie: cookie }, body: fd });
};
const png = (bytes: Uint8Array = PNG) => new Blob([bytes], { type: "image/png" });
type PromoJson = { photos: { id: string; url: string; thumbUrl: string; width: number; height: number }[]; limit: number; plan: string; paused: string };
const promosOf = async (): Promise<PromoJson> => (await (await site("/api/app/promos?workspaceId=" + WS, cookieA)).json()) as PromoJson;
const promoOrder = (ids: string[], cookie = cookieA) => site("/api/app/promos/order", cookie, { method: "PUT", body: JSON.stringify({ workspaceId: WS, ids }) });
const promoDelete = (id: string, cookie = cookieA) => site("/api/app/promos/photo/" + id + "?workspaceId=" + WS, cookie, { method: "DELETE" });
const promoList = async (): Promise<{ url: string }[]> => ((await (await fetch(B + Q + "/api/promos")).json()) as { promos: { url: string }[] }).promos;
await setPlan("free");
check("staff can't see the promos (403)", (await site("/api/app/promos?workspaceId=" + WS, cookieB)).status === 403);
check("staff can't add promos (403)", (await putPromo(png(), png(), "w=2&h=3", cookieB)).status === 403);
check("staff can't reorder promos (403)", (await promoOrder([], cookieB)).status === 403);
check("staff can't delete promos (403)", (await promoDelete("0123456789ab", cookieB)).status === 403);
check("a shop with no promos: the join page has an empty promo list", (await pageText("")).includes("const PROMOS = [];"));
check("promo without its small copy refused (400)", (await putPromo(png(), null)).status === 400);
check("promo small copy over 100 KB refused (413)", (await putPromo(png(), png(new Uint8Array(100 * 1024 + 1)))).status === 413);
check("promo over 700 KB refused (413)", (await putPromo(png(new Uint8Array(700 * 1024 + 1)), png())).status === 413);
check("SVG promo refused (415)", (await putPromo(new Blob(["<svg/>"], { type: "image/svg+xml" }), png())).status === 415);
check("empty promo refused (400)", (await putPromo(png(new Uint8Array(0)), png())).status === 400);
check("promo with a bad size refused (400)", (await putPromo(png(), png(), "w=0&h=1")).status === 400);
check("refused promos left nothing behind", (await promosOf()).photos.length === 0);
check("Free: owner adds a promo", (await putPromo(png(), png())).ok);
const secondPromo = await putPromo(png(), png());
const secondErr = ((await secondPromo.json()) as { error: string }).error;
check("Free: a 2nd promo -> 409, saying Pro shows 3", secondPromo.status === 409 && secondErr.includes("Pro shows up to 3"), secondErr);
await setPlan("pro");
const p2 = await putPromo(png(), png()), p3 = await putPromo(png(), png()), p4 = await putPromo(png(), png());
const pro = await promosOf();
check("Pro: 3 promos, a 4th -> 409", p2.ok && p3.ok && p4.status === 409 && pro.photos.length === 3 && pro.limit === 3 && pro.paused === "", JSON.stringify(pro));
const pr = await fetch(B + pro.photos[0]!.url), pt = await fetch(B + pro.photos[0]!.thumbUrl);
check("promo and its small copy are served as images, cached for good", pr.ok && pt.ok && pr.headers.get("Content-Type") === "image/png" && (pr.headers.get("Cache-Control") ?? "").includes("immutable"));
check("owner reorders promos", (await promoOrder(pro.photos.map((x) => x.id).reverse())).ok && (await promosOf()).photos[0]!.id === pro.photos[2]!.id);
check("stale promo order -> 409", (await promoOrder([pro.photos[0]!.id])).status === 409);
check("the join page lists the first promo", (await pageText("")).includes(pro.photos[2]!.url));
check("the TV's promo list has all 3 on Pro", (await promoList()).length === 3);
await setPlan("free");
const down = await promosOf();
const listed = await promoList();
check("after a downgrade only the first promo reaches customers", listed.length === 1 && listed[0]!.url === pro.photos[2]!.url && (await pageText("")).includes(pro.photos[2]!.url) && !(await pageText("")).includes(pro.photos[0]!.url), JSON.stringify(listed));
check("after a downgrade the owner sees all 3, 2 paused", down.photos.length === 3 && down.limit === 1 && down.paused === "2 promos are paused. Free shows up to 1.", JSON.stringify(down));
check("after a downgrade adding is refused (409)", (await putPromo(png(), png())).status === 409);
check("deleting a made-up promo -> 404", (await promoDelete("0123456789ab")).status === 404);
check("owner deletes a promo, both files go", (await promoDelete(pro.photos[0]!.id)).ok && (await fetch(B + pro.photos[0]!.url)).status === 404 && (await fetch(B + pro.photos[0]!.thumbUrl)).status === 404);
check("odd promo addresses -> 404", (await fetch(B + "/promo/../wrangler.jsonc")).status === 404 && (await fetch(B + "/promo/x")).status === 404);
const PROMO_URL = (await promosOf()).photos[0]!.url; // kept for the turned-off checks below
check("another shop's join page doesn't show these promos", !(await (await fetch(B + "/q/" + otherSlug)).text()).includes(PROMO_URL));
await localSql('alter table "promo_photo" rename to "promo_photo_hidden"');
const noPromoTable = await fetch(B + Q);
await localSql('alter table "promo_photo_hidden" rename to "promo_photo"');
check("without the promo table the join page still opens, with no promos", noPromoTable.status === 200 && (await noPromoTable.text()).includes("const PROMOS = [];"), String(noPromoTable.status));
await setPlan("pro");
check("owner removes B again", (await site("/api/app/members/remove", cookieA, { method: "POST", body: JSON.stringify({ workspaceId: WS, userId: bId }) })).ok);
check("reports for an unknown counter -> 404", (await site("/api/app/reports?workspaceId=" + WS + "&queueId=nope", cookieA)).status === 404);
// ---------- activity log (paid plans) ----------
interface LogJson { rows: { what: string; who: string; num: number | null; counter: string }[]; dates: string[]; date: string }
const log1 = await (await site("/api/app/log?workspaceId=" + WS, cookieA)).json() as LogJson;
check("activity log: owner's own Notify is logged with their name", log1.rows.some((r) => r.what === "Notified" && r.who === "Ana"), JSON.stringify(log1.rows.slice(0, 4)));
check("activity log: customers' joins and new days are logged", log1.rows.some((r) => r.what === "Took a number" && r.who === "Customer") && log1.rows.some((r) => r.what === "Started a new day"));
check("activity log never holds customer names", !JSON.stringify(log1).includes("Zed Secret"));
check("activity log: a header sent from outside can't fake who did it", await (async () => {
  const t = await postJson<TicketJson>("/api/join", {});
  await fetch(B + Q + "/api/buzz/" + t.id, { method: "POST", headers: { "Content-Type": "application/json", Cookie: COOKIE, "X-Aqona-Actor": "Mallory" } });
  const l = await (await site("/api/app/log?workspaceId=" + WS, cookieA)).json() as LogJson;
  return !JSON.stringify(l).includes("Mallory") && l.rows[0]!.who === "Ana";
})());
const csv = await site("/api/app/log?workspaceId=" + WS + "&format=csv", cookieA);
check("activity log downloads as CSV", csv.ok && (csv.headers.get("Content-Type") ?? "").startsWith("text/csv") && (await csv.text()).startsWith("Time,Counter,Ticket,What,Who"));
check("another shop's owner can't see the activity log (403)", (await site("/api/app/log?workspaceId=" + WS, cookieB)).status === 403);
// ---------- serving windows (Pro: up to 5 per counter) ----------
interface WinState { windows: { id: string; name: string }[]; activeWindows: { id: string; name: string }[]; windowLimit: number }
const saveWins = (windows: unknown, headers: Record<string, string> = asPhone()) => post("/api/windows", { windows }, headers);
check("windows: owner saves two windows on Pro", (await saveWins([{ name: "Room 1" }, { name: "Room 2" }])).ok);
const ws1 = await getJson<WinState>("/api/state");
check("windows: staff state lists them, plan limit 5", ws1.activeWindows.length === 2 && ws1.windowLimit === 5, JSON.stringify(ws1.windows));
const [room1, room2] = ws1.windows;
check("windows: someone not the owner can't change them (403)", (await site(Q + "/api/windows", cookieB, { method: "POST", body: JSON.stringify({ windows: [] }) })).status === 403);
{
  const six = await saveWins(Array.from({ length: 6 }, (_, i) => ({ name: "W" + i })), { ...asPhone(), "X-Aqona-Windows": "100" });
  const sixBody = await six.json() as { next?: string | null; limit?: number };
  check("windows: a limit header sent from outside is ignored (6 windows -> 402)", six.status === 402);
  check("windows: the 402 on Pro names Max as the plan with more windows", sixBody.next === "max" && sixBody.limit === 5, JSON.stringify(sixBody));
}
const wt = await postJson<TicketJson>("/api/join", {});
check("windows: Notify without a window -> 409 (pick again)", (await post("/api/buzz/" + wt.id)).status === 409);
check("windows: Notify to Room 2", (await post("/api/buzz/" + wt.id, { window: room2!.id })).ok);
check("windows: the phone is told Room 2", (await getJson<{ windowName: string | null }>("/api/status/" + wt.id)).windowName === "Room 2");
check("windows: the TV shows Room 2 next to the number", JSON.stringify((await (await site(Q + "/api/display")).json() as { windows?: Record<string, string> }).windows) === JSON.stringify({ [wt.num]: "Room 2" }));
check("windows: renaming updates the phone", (await saveWins([{ id: room1!.id, name: "Room 1" }, { id: room2!.id, name: "Kuwarto 2" }])).ok &&
  (await getJson<{ windowName: string | null }>("/api/status/" + wt.id)).windowName === "Kuwarto 2");
const wlog = await (await site("/api/app/log?workspaceId=" + WS, cookieA)).json() as LogJson;
check("windows: the activity log says which window", wlog.rows.some((r) => r.what === "Notified · Room 2"), JSON.stringify(wlog.rows.slice(0, 3)));
check("windows: the staff page script still parses", parses(scripts(await pageText("/staff"))));
check("windows: a third window, then back on Free only the first is active", (await saveWins([...ws1.windows, { name: "Room 3" }])).ok);
const winSock = new Socket("/ws/staff");
await winSock.opened;
await setPlan("free");
const ws2 = await getJson<WinState>("/api/state");
check("windows: open staff screens are told when the plan's window limit changes", await winSock.next((m) => m.type === "state" && (m as unknown as WinState).windowLimit === 1).then(() => true, () => false));
winSock.close();
check("windows: on Free the limit is 1 and the rest are paused (kept)", ws2.windowLimit === 1 && ws2.activeWindows.length === 1 && ws2.windows.length === 3, JSON.stringify(ws2));
const wt2 = await postJson<TicketJson>("/api/join", {});
check("windows: on Free, Notify works without a window", (await post("/api/buzz/" + wt2.id)).ok);
{
  const four = await saveWins([...ws2.windows, { name: "Room 4" }]);
  const fourBody = await four.json() as { next?: string | null };
  check("windows: on Free the owner can't add one (402, Pro has more) but can remove them", four.status === 402 && fourBody.next === "pro" && (await saveWins([])).ok, JSON.stringify(fourBody));
}
await setPlan("free");
check("activity log on Free -> 402", (await site("/api/app/log?workspaceId=" + WS, cookieA)).status === 402);
check("back on Free, the shop's colours stop showing", !(await pageText("")).includes("--accent:#0F766E"));

// ---------- plans: grace and pausing (the plan comes from paid periods) ----------
{
  const DAY = 86_400_000;
  interface MeWs { id: string; plan: string; billing: { status: string }; banner: string | null; queues: { id: string; slug: string; paused: boolean }[] }
  const meWs = async (): Promise<MeWs> => ((await (await site("/api/app/me", cookieA)).json()) as { workspaces: MeWs[] }).workspaces.find((w) => w.id === WS)!;
  const joinAt = (q: string) => site(q + "/api/join", "", { method: "POST", body: "{}", headers: asPhone() });
  await setPlan("pro");
  const add = await site("/api/app/queues", cookieA, { method: "POST", body: JSON.stringify({ workspaceId: WS, name: "Smoke Two" }) });
  const q2 = (await add.json()) as { id: string; slug: string };
  const Q2 = `/q/${q2.slug}`;
  check("Pro: owner adds a second counter", add.ok && !!q2.slug, String(add.status));
  const j2 = await joinAt(Q2);
  const t2 = ((await j2.clone().json()) as TicketJson).id;
  check("Pro: a customer joins the second counter", j2.ok);
  const pick = await (await site(Q2 + "/pick")).text();
  check("pick page lists both counters, with their own addresses (public, from either counter)", pick.includes(`"href":"${Q}"`) && pick.includes(`"href":"${Q2}"`) && pick.includes('"waiting":1') && !pick.includes("__PICK__"));
  check("the print kit offers the all-counters QR with several counters", /const COUNTERS = ([2-9]|10);/.test(await (await site(Q + "/qr", cookieA)).text()));
  await setPeriod(Date.now() - 33 * DAY, Date.now() - 3 * DAY);
  const grace = await meWs();
  check("plan ended 3 days ago: still Pro, in grace", grace.plan === "pro" && grace.billing.status === "grace", JSON.stringify(grace));
  check("grace: owner sees the renew banner", /^Your free Pro time ended on .+\. Renew by .+, or extra counters pause\.$/.test(grace.banner ?? ""), String(grace.banner));
  check("grace: the second counter still takes customers", (await joinAt(Q2)).ok);
  await setPeriod(Date.now() - 40 * DAY, Date.now() - 10 * DAY);
  const after = await meWs();
  check("plan ended 10 days ago: back on Free", after.plan === "free" && after.billing.status === "free", JSON.stringify(after));
  check("after grace: the newest counter is paused, the first is not",
    after.queues.find((q) => q.id === q2.id)?.paused === true && after.queues.find((q) => `/q/${q.slug}` === Q)?.paused === false, JSON.stringify(after.queues));
  const nPaused = after.queues.filter((q) => q.paused).length;
  check("after grace: owner sees how many counters are paused", nPaused === after.queues.length - 1 && after.banner === `You're on Free. ${nPaused === 1 ? "1 counter is" : nPaused + " counters are"} paused.`, String(after.banner));
  const refused = await joinAt(Q2);
  const refusedBody = (await refused.json()) as { error: string; message: string };
  check("paused counter refuses new customers (409)", refused.status === 409 && refusedBody.error === "paused" && refusedBody.message === "This counter is paused. Please ask the staff.", JSON.stringify(refusedBody));
  check("customer page knows the paused message", (await (await site(Q)).text()).includes("errPaused: 'This counter is paused. Please ask the staff.'"));
  check("the first counter still takes customers", (await joinAt(Q)).ok);
  check("paused counter's join page says so", (await (await site(Q2)).text()).includes('"paused":true'));
  check("first counter's join page isn't paused", (await (await site(Q)).text()).includes('"paused":false'));
  check("paused counter's display screen says so", (await (await site(Q2 + "/display")).text()).includes("const PAUSED = true;"));
  check("first counter's display screen isn't paused", (await (await site(Q + "/display")).text()).includes("const PAUSED = false;"));
  check("paused counter's poster says so", (await (await site(Q2 + "/qr", cookieA)).text()).includes("const PAUSED = true;"));
  check("the pick page marks the paused counter", new RegExp(`"href":"${Q2}","name":"[^"]+","waiting":\\d+,"waitMin":[^,]+,"paused":true`).test(await (await site(Q + "/pick")).text()));
  check("a customer already waiting at a paused counter can still be notified", (await site(Q2 + "/api/buzz/" + t2, cookieA, { method: "POST" })).ok);
  check("their ticket page still works", (await site(Q2 + "/t/" + t2)).status === 200);
  await setPlan("pro");
  check("paying again turns the counter back on", (await joinAt(Q2)).ok);
  await site("/api/app/queues/" + q2.id, cookieA, { method: "DELETE" });
  await setPlan("free");
}

// ---------- food park (C2): one QR for the counters of several shops ----------
{
  type ParkJson = { max: boolean; park: { name: string; url: string; inviteLink: string; stalls: { id: string; name: string }[] } | null; mine: { id: string; name: string; park: string | null }[] };
  const parkGet = async (ws: string, cookie: string) => (await (await site("/api/app/park?workspaceId=" + ws, cookie)).json()) as ParkJson;
  const parkPost = (path: string, body: Record<string, unknown>, cookie = cookieA) => site("/api/app/park" + path, cookie, { method: "POST", body: JSON.stringify(body) });
  const setMax = (endsAt: number) => localSql(`update "plan_period" set voided_at = ${Date.now()}, voided_by = 'smoke' where workspace_id = '${WS_SQL}' and voided_at is null; ` +
    `insert into "plan_period" (id, workspace_id, plan, cycle, starts_at, ends_at, amount_php, method, recorded_by, created_at) ` +
    `values (lower(hex(randomblob(16))), '${WS_SQL}', 'max', 'custom', ${endsAt - 30 * 86_400_000}, ${endsAt}, 0, 'comp', 'smoke', ${Date.now()})`);
  const wsOfB = ((await (await site("/api/app/me", cookieB)).json()) as { workspaces: { id: string; role: string }[] }).workspaces.find((w) => w.role === "owner")!.id;
  check("park on Free -> 402", (await parkPost("", { workspaceId: WS, name: "Smoke Park" })).status === 402);
  await setMax(Date.now() + 86_400_000);
  check("Max: the owner makes a park", (await parkPost("", { workspaceId: WS, name: `Smoke Park ${run}` })).ok);
  check("park without a name -> 400", (await parkPost("", { workspaceId: WS, name: " " })).status === 400);
  check("another shop's owner can't see or edit the park (403)", (await site("/api/app/park?workspaceId=" + WS, cookieB)).status === 403 && (await parkPost("", { workspaceId: WS, name: "Mine" }, cookieB)).status === 403);
  const a = await parkGet(WS, cookieA), b = await parkGet(wsOfB, cookieB);
  const P = new URL(a.park!.url).pathname, token = a.park!.inviteLink.split("/").pop()!, mineA = a.mine[0]!.id, mineB = b.mine[0]!.id;
  check("the park's owner adds their own counter", (await parkPost("/add", { workspaceId: WS, queueId: mineA })).ok);
  check("the print kit offers the park's QR", (await (await site(Q + "/qr", cookieA)).text()).includes(`"url":"${B}${P}"`));
  check("...but can't add another shop's counter (400)", (await parkPost("/add", { workspaceId: WS, queueId: mineB })).status === 400);
  check("...or accept the invite for them (403)", (await parkPost("/join", { token, queueId: mineB })).status === 403);
  check("a stall can't join with a wrong link (404)", (await parkPost("/join", { token: "0".repeat(24), queueId: mineB }, cookieB)).status === 404);
  check("the invite page names the park and the stall owner's counters", (await (await site("/park-invite/" + token, cookieB)).text()).includes(mineB));
  check("the invite page shows no counters when signed out", !(await (await site("/park-invite/" + token)).text()).includes(mineB));
  check("a Free shop joins with the link", (await parkPost("/join", { token, queueId: mineB }, cookieB)).ok);
  check("joining twice -> 409", (await parkPost("/join", { token, queueId: mineB }, cookieB)).status === 409);
  check("the stall's owner sees where it's listed", (await parkGet(wsOfB, cookieB)).mine[0]!.park === `Smoke Park ${run}`);
  const page = async () => { const r = await site(P); return { status: r.status, html: await r.text() }; };
  const open = await page();
  const lines = (html: string) => (html.match(/"href":"\/q\//g) ?? []).length;
  check("the public park page lists both stalls", open.status === 200 && lines(open.html) === 2 && open.html.includes('"closed":false') && !open.html.includes("__PICK__"), String(lines(open.html)));
  check("the park page isn't for search engines", (await site(P)).headers.get("X-Robots-Tag") === "noindex");
  check("the park's owner can't open the stall's staff page (403)", (await site(`/q/${(open.html.match(/"href":"\/q\/([a-z0-9-]+)"/g) ?? []).map((x) => x.slice(11, -1)).find((x) => "/q/" + x !== Q)}/staff`, cookieA)).status === 403);
  check("the order can change", (await parkPost("/order", { workspaceId: WS, ids: [mineB, mineA] })).ok && (await parkGet(WS, cookieA)).park!.stalls[0]!.id === mineB);
  check("an order that misses a stall -> 409", (await parkPost("/order", { workspaceId: WS, ids: [mineA] })).status === 409);
  check("a new link stops the old one", (await parkPost("/invite", { workspaceId: WS })).ok && (await (await site("/park-invite/" + token)).text()).includes('"state":"missing"'));
  await setMax(Date.now() - 3 * 86_400_000);
  check("Max ended 3 days ago: the park is still open (grace)", (await page()).html.includes('"closed":false'));
  await setMax(Date.now() - 10 * 86_400_000);
  const closed = await page();
  check("after grace the list is closed and names no stall", closed.status === 200 && closed.html.includes('"closed":true') && lines(closed.html) === 0);
  check("...and the print kit no longer offers its QR", (await (await site(Q + "/qr", cookieA)).text()).includes("const PARK = null;"));
  check("...the stalls' own pages still work", (await site(Q)).status === 200);
  check("...and adding needs Max again (402)", (await parkPost("/add", { workspaceId: WS, queueId: mineA })).status === 402);
  await setMax(Date.now() + 86_400_000);
  check("with Max again the same stalls are back", lines((await page()).html) === 2);
  check("a stall leaves on its own", (await parkPost("/leave", { queueId: mineB }, cookieB)).ok && lines((await page()).html) === 1);
  check("the park's owner removes a stall", (await parkPost("/remove", { workspaceId: WS, queueId: mineA })).ok && lines((await page()).html) === 0);
  check("an unknown park -> 404", (await site("/p/no-such-park-zz")).status === 404);
  await setPlan("free");
}

// ---------- billing: test checkout and auto-renew (needs PAYMENT_PROVIDER=simulated) ----------
interface SubJson { id: string; plan: string; cycle: string; status: string; cancelAtPeriodEnd: boolean; startsAt: number }
interface BillingJson { provider: string | null; state: { plan: string; status: string; endsAt: number | null }; current: SubJson | null; scheduled: SubJson | null; subscriptions: SubJson[]; payments: { method: string; subscriptionId: string | null; startsAt: number }[] }
const billing = async (cookie = cookieA) => (await site("/api/app/billing?workspaceId=" + WS, cookie)).json() as Promise<BillingJson>;
const billPost = (p: string, body: Record<string, unknown>, cookie = cookieA) => site("/api/app/billing" + p, cookie, { method: "POST", body: JSON.stringify(body) });
const checkout = async (plan: string, cycle: string) => {
  const r = await billPost("/checkout", { workspaceId: WS, plan, cycle });
  const d = (await r.json()) as { url?: string; error?: string };
  return { status: r.status, url: d.url ?? "", id: (d.url ?? "").split("/").pop() ?? "", error: d.error };
};
const simulate = (subscriptionId: string, outcome: string) => billPost("/simulate", { subscriptionId, outcome });
type MeBill = { id: string; plan: string; banner: string | null; billing: { status: string; autoRenew: boolean; pastDue: boolean } };
const meBill = async (): Promise<MeBill> => ((await (await site("/api/app/me", cookieA)).json()) as { workspaces: MeBill[] }).workspaces.find((w) => w.id === WS)!;
{
  const b0 = await billing();
  check("billing: test payments are on locally", b0.provider === "simulated" && b0.state.plan === "free", JSON.stringify(b0).slice(0, 200));
  check("billing: another shop's owner can't see it (403)", (await site("/api/app/billing?workspaceId=" + WS, cookieB)).status === 403);
  check("billing: another shop's owner can't start a checkout (403)", (await billPost("/checkout", { workspaceId: WS, plan: "pro", cycle: "month" }, cookieB)).status === 403);
  check("billing: another shop's owner can't cancel (403)", (await billPost("/cancel", { workspaceId: WS }, cookieB)).status === 403);
  check("billing: a made-up plan is refused (400)", (await billPost("/checkout", { workspaceId: WS, plan: "gold", cycle: "month" })).status === 400);
  const pro = await checkout("pro", "month");
  check("checkout Pro: goes to the test checkout page", pro.status === 200 && pro.url === "/app/billing/checkout/" + pro.id, JSON.stringify(pro));
  const page = await site(pro.url, cookieA);
  check("test checkout page says no real money", page.status === 200 && (await page.text()).includes("Test payment. No real money is taken."));
  check("another shop's owner can't open it", (await site(pro.url, cookieB)).status !== 200);
  check("another shop's owner can't pay it (403)", (await billPost("/simulate", { subscriptionId: pro.id, outcome: "paid" }, cookieB)).status === 403);
  const declined = await simulate(pro.id, "declined");
  check("card declined (test): not paid, plan stays Free", declined.ok && ((await declined.json()) as { ok: boolean }).ok === false && (await meBill()).plan === "free");
  // Two taps at once (two tabs): only one payment may count.
  const both = await Promise.all([simulate(pro.id, "paid"), simulate(pro.id, "paid")]);
  const paid = both.find((r) => r.ok) ?? both[0]!;
  const paidBody = (await paid.json()) as { ok: boolean; next: string };
  check("pay (test): goes to the checking page", paid.ok && paidBody.next === "/app/billing/done?sub=" + pro.id, JSON.stringify(paidBody));
  check("checking page loads", (await site(paidBody.next, cookieA)).status === 200);
  const me1 = await meBill();
  check("paid: shop is on Pro with auto-renew on and no banner", me1.plan === "pro" && me1.billing.autoRenew && me1.banner === null, JSON.stringify(me1));
  check("paying the same checkout again is refused (409)", (await simulate(pro.id, "paid")).status === 409);
  const b1 = await billing();
  check("one payment recorded for that checkout (two taps at once)", b1.payments.filter((x) => x.subscriptionId === pro.id).length === 1 && b1.current?.id === pro.id);
  check("same plan again is refused (409)", (await checkout("pro", "month")).status === 409);
  check("cancel auto-renew", (await billPost("/cancel", { workspaceId: WS })).ok && (await billing()).current?.cancelAtPeriodEnd === true);
  check("buying the plan being cancelled says turn auto-renew back on (409)", (await checkout("pro", "month")).error === "Turn auto-renew back on instead.");
  check("turn auto-renew back on", (await billPost("/resume", { workspaceId: WS })).ok && (await billing()).current?.cancelAtPeriodEnd === false);
  // A change scheduled for later, then an upgrade: the scheduled one must not survive (no double charging).
  const later = await checkout("pro", "year");
  await simulate(later.id, "paid");
  check("Pro yearly scheduled for when Pro monthly ends", (await billing()).scheduled?.id === later.id);
  // Upgrade: Max starts now and replaces Pro at once.
  const max = await checkout("max", "month");
  const t0 = Date.now();
  await simulate(max.id, "paid");
  const b2 = await billing();
  const maxPeriod = b2.payments.find((x) => x.subscriptionId === max.id);
  check("upgrade to Max: on Max now", (await meBill()).plan === "max" && b2.current?.id === max.id);
  check("upgrade to Max: starts now, not after Pro ends", !!maxPeriod && Math.abs(maxPeriod.startsAt - t0) < 60_000, JSON.stringify(maxPeriod));
  check("upgrade to Max: the Pro subscription is cancelled", b2.subscriptions.find((x) => x.id === pro.id)?.status === "canceled", JSON.stringify(b2.subscriptions));
  check("upgrade to Max: the scheduled Pro yearly is cancelled too", b2.subscriptions.find((x) => x.id === later.id)?.status === "canceled" && b2.scheduled === null, JSON.stringify(b2.subscriptions));
  // Downgrade: Pro starts when the Max month ends; Max stops renewing then.
  const down = await checkout("pro", "month");
  const b3 = await billing();
  check("downgrade to Pro: checkout made", down.status === 200, JSON.stringify(down));
  await simulate(down.id, "paid");
  const b4 = await billing();
  check("downgrade to Pro: scheduled for when Max ends", b4.scheduled?.id === down.id && b4.scheduled.startsAt === b3.state.endsAt, JSON.stringify({ s: b4.scheduled, e: b3.state.endsAt }));
  check("downgrade to Pro: Max stays until then, auto-renew off", (await meBill()).plan === "max" && b4.current?.plan === "max" && b4.current.cancelAtPeriodEnd === true);
  check("keeping Max instead cancels the scheduled change", (await billPost("/resume", { workspaceId: WS })).ok && await (async () => {
    const b5 = await billing();
    return b5.scheduled === null && b5.current?.plan === "max" && !b5.current.cancelAtPeriodEnd && b5.subscriptions.find((x) => x.id === down.id)?.status === "canceled";
  })());
  // Two changes scheduled one after the other: only the newest is kept.
  const d1 = await checkout("pro", "month"); await simulate(d1.id, "paid");
  const d2 = await checkout("pro", "year"); await simulate(d2.id, "paid");
  const b6 = await billing();
  check("a second scheduled change replaces the first", b6.scheduled?.id === d2.id && b6.subscriptions.find((x) => x.id === d1.id)?.status === "canceled" &&
    b6.subscriptions.filter((x) => x.status === "active" && x.startsAt > Date.now()).length === 1, JSON.stringify(b6.subscriptions.map((x) => [x.plan, x.cycle, x.status])));
  await billPost("/resume", { workspaceId: WS }); // keep Max for the admin checks
  // A subscription with a provider this build can't reach is never changed only in our database.
  const wsB = ((await (await site("/api/app/me", cookieB)).json()) as { workspaces: { id: string; role: string }[] }).workspaces.find((w) => w.role === "owner")!.id;
  await localSql(`insert into billing_subscription (id, workspace_id, provider, provider_ref, plan, cycle, status, cancel_at_period_end, starts_at, created_by, created_at, updated_at) values (lower(hex(randomblob(16))), '${wsB.replace(/'/g, "")}', 'paymongo', 'subs_down_${run}', 'pro', 'month', 'active', 0, ${Date.now() - 60_000}, 'smoke', ${Date.now()}, ${Date.now()})`);
  const downCancel = await billPost("/cancel", { workspaceId: wsB }, cookieB);
  check("cancelling while PayMongo can't be reached is refused with a message (502)", downCancel.status === 502 && ((await downCancel.json()) as { error?: string }).error?.includes("couldn't reach PayMongo") === true);
  check("...and auto-renew stays on here", (await (await site("/api/app/billing?workspaceId=" + wsB, cookieB)).json() as BillingJson).current?.cancelAtPeriodEnd === false);
  check("dashboard has a Billing tab", (await (await site("/app", cookieA)).text()).includes('id="tab-billing"'));
}

{
  const ADMIN = "smoke-admin@aqona.test";
  const cookieAdmin = await devLogin(ADMIN, B);
  if ((await site("/api/admin/shops", cookieAdmin)).status !== 200) {
    console.log(`FAIL admin set-up: set SUPERADMIN_EMAILS=${ADMIN} in .dev.vars and restart npm run dev`);
    fails++;
  } else {
    const adminPost = (p: string, body: unknown, cookie = cookieAdmin) => site(p, cookie, { method: "POST", body: JSON.stringify(body) });
    // Time machine for test subscriptions (the shop is on Max from the billing checks above).
    const tm = (subscriptionId: string, action: string, cookie = cookieAdmin) => adminPost("/api/admin/simulate", { subscriptionId, action }, cookie);
    const bNow = await billing();
    const maxSub = bNow.current!;
    const proSub = bNow.subscriptions.find((x) => x.plan === "pro" && x.cycle === "month")!;
    const total = async () => ((await (await site("/api/admin/overview", cookieAdmin)).json()) as { monthTotal: number }).monthTotal;
    const total0 = await total();
    check("time machine: a shop owner can't use it (404)", (await tm(maxSub.id, "renew-paid", cookieA)).status === 404);
    check("time machine: unknown subscription (404)", (await tm("00000000-0000-0000-0000-000000000000", "renew-paid")).status === 404);
    check("time machine: unknown action (400)", (await tm(maxSub.id, "explode")).status === 400);
    const detailTm = (await (await site("/api/admin/shops/" + WS, cookieAdmin)).json()) as { subscriptions: { id: string }[] };
    check("admin sees the shop's subscriptions", detailTm.subscriptions.some((x) => x.id === maxSub.id) && detailTm.subscriptions.some((x) => x.id === proSub.id));
    check("renewal failed: grace with the card warning", (await tm(maxSub.id, "renew-failed")).ok && await (async () => {
      const m = await meBill();
      return m.plan === "max" && m.billing.status === "grace" && m.billing.pastDue && (m.banner ?? "").startsWith("We couldn't charge your card for Max.");
    })());
    check("renewal paid: back to active", (await tm(maxSub.id, "renew-paid")).ok && (await meBill()).billing.status === "active");
    check("test payments don't count as money received", (await total()) === total0, `${total0} -> ${await total()}`);
    check("subscription ended: grace", (await tm(maxSub.id, "end")).ok && (await meBill()).billing.status === "grace" && (await billing()).subscriptions.find((x) => x.id === maxSub.id)?.status === "ended");
    check("skip past grace: Free", (await tm(maxSub.id, "skip-grace")).ok && (await meBill()).plan === "free");
    await setPlan("free"); // start the admin checks from Free
    const planOfA = async () => ((await (await site("/api/app/me", cookieA)).json()) as { workspaces: { id: string; plan: string }[] }).workspaces.find((w) => w.id === WS)!.plan;
    const signedOut = await site("/admin");
    check("signed out: /admin -> the admin sign-in page", signedOut.status === 302 && signedOut.headers.get("location") === "/admin/login", String(signedOut.status));
    const adminLogin = await site("/admin/login");
    const adminLoginHtml = await adminLogin.text();
    check("signed out: /admin/login is the sign-in page in admin mode, not indexed",
      adminLogin.status === 200 && adminLoginHtml.includes('const MODE = {"admin":true,"signedInAs":null}') && adminLoginHtml.includes('const NEXT = "/admin/login"') && adminLogin.headers.get("X-Robots-Tag") === "noindex");
    const ownerAdminLogin = await site("/admin/login", cookieA);
    check("a shop owner: /admin/login says signed in, not as an admin", ownerAdminLogin.status === 200 && /"signedInAs":"smoke-a-/.test(await ownerAdminLogin.text()));
    const adminAdminLogin = await site("/admin/login", cookieAdmin);
    check("admin: /admin/login -> /admin", adminAdminLogin.status === 302 && adminAdminLogin.headers.get("location") === "/admin");
    check("/login is not in admin mode", (await (await site("/login")).text()).includes('const MODE = {"admin":false,"signedInAs":null}'));
    check("signed out: admin API -> 404", (await site("/api/admin/shops")).status === 404);
    check("a shop owner: /admin -> 404", (await site("/admin", cookieA)).status === 404);
    check("a shop owner: admin API -> 404", (await site("/api/admin/shops", cookieA)).status === 404);
    check("a shop owner can't give free time (404)", (await adminPost("/api/admin/periods", { workspaceId: WS, kind: "comp", plan: "pro", days: 30 }, cookieA)).status === 404);
    const page = await site("/admin", cookieAdmin);
    check("admin opens /admin, not indexed", page.status === 200 && page.headers.get("X-Robots-Tag") === "noindex");
    const shops = (await (await site("/api/admin/shops", cookieAdmin)).json()) as { shops: { id: string; ownerEmail: string }[] };
    check("admin sees the shop and its owner", shops.shops.some((s) => s.id === WS && s.ownerEmail.startsWith("smoke-a-")));
    const before = ((await (await site("/api/admin/overview", cookieAdmin)).json()) as { monthCount: number }).monthCount;
    const comp = await adminPost("/api/admin/periods", { workspaceId: WS, kind: "comp", plan: "pro", days: 30, note: "pilot" });
    check("admin gives 30 days of free Pro", comp.ok && !!((await comp.json()) as { id?: string }).id, String(comp.status));
    check("the shop is on Pro now", (await planOfA()) === "pro");
    const detail = (await (await site("/api/admin/shops/" + WS, cookieAdmin)).json()) as { next: { month: { startsAt: number; endsAt: number } } };
    const manual = (reference: string, extra: Record<string, unknown> = {}) => adminPost("/api/admin/periods",
      { workspaceId: WS, kind: "manual", plan: "pro", cycle: "month", amountPhp: 299, startsAt: detail.next.month.startsAt, endsAt: detail.next.month.endsAt, reference, ...extra });
    check("payment with a blank reference saves", (await manual("")).ok);
    check("a second payment with a blank reference saves too", (await manual(" ")).ok);
    check("a reference is recorded once", (await manual(`smoke-ref-${run}`)).ok && (await manual(`smoke-ref-${run}`)).status === 409);
    check("end before start is refused (400)", (await manual("", { endsAt: detail.next.month.startsAt - 1 })).status === 400);
    check("free time needs 1 to 366 days (400)", (await adminPost("/api/admin/periods", { workspaceId: WS, kind: "comp", plan: "pro", days: 0 })).status === 400);
    check("unknown shop (404)", (await adminPost("/api/admin/periods", { workspaceId: "nope", kind: "comp", plan: "pro", days: 5 })).status === 404);
    const after = ((await (await site("/api/admin/overview", cookieAdmin)).json()) as { monthCount: number; signups: unknown[] });
    check("this month's payments count the 3 just recorded", after.monthCount === before + 3, `${before} -> ${after.monthCount}`);
    check("sign-ups list covers 30 days", after.signups.length === 30);
    const periods = ((await (await site("/api/admin/shops/" + WS, cookieAdmin)).json()) as { periods: { id: string; voidedAt: number | null }[] }).periods;
    for (const p of periods.filter((x) => x.voidedAt === null)) await adminPost(`/api/admin/periods/${p.id}/void`, {});
    check("after voiding every record the shop is on Free", (await planOfA()) === "free");
    check("voiding twice is refused (409)", (await adminPost(`/api/admin/periods/${periods[0]!.id}/void`, {})).status === 409);
    check("voiding from another site is refused", (await fetch(B + `/api/admin/periods/${periods[0]!.id}/void`, { method: "POST", headers: { Cookie: cookieAdmin, Origin: "https://evil.example" } })).status === 403);

    // ---------- Free plan's 300 tickets a day: an allowance, not a wall ----------
    const cookieD = await devLogin(`smoke-d-${run}@example.com`, B);
    const shopD = (await (await site("/api/app/onboard", cookieD, { method: "POST", body: JSON.stringify({ businessName: `Busy Shop ${run}` }) })).json()) as { slug: string; workspaceId: string };
    // (Each join also asks Cloudflare's bot check, which now and then times out: one retry, so 300 really are 300.)
    const joinD = async () => {
      const r = await site(`/q/${shopD.slug}/api/join`, "", { method: "POST", headers: asPhone(), body: "{}" });
      return r.status === 403 ? site(`/q/${shopD.slug}/api/join`, "", { method: "POST", headers: asPhone(), body: "{}" }) : r;
    };
    let last = 0;
    for (let i = 0; i < 300; i++) last = ((await (await joinD()).json()) as TicketJson).num;
    const busyOf = async () => ((await (await site("/api/admin/shops", cookieAdmin)).json()) as { shops: { id: string; busy: { days: number } | null }[] }).shops.find((x) => x.id === shopD.workspaceId)?.busy ?? null;
    check("300 tickets on a Free counter: all given, nothing recorded yet", last === 300 && (await busyOf()) === null, String(last));
    // Before migration 0010 (or if the database write fails), ticket 301 must still be given and the admin list
    // must still load; the day is just not recorded.
    await localSql('drop table if exists "ticket_allowance_day"');
    const key301 = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const join301 = () => site(`/q/${shopD.slug}/api/join`, "", { method: "POST", headers: asPhone(), body: JSON.stringify({ key: key301 }) });
    const t301 = await join301();
    check("ticket 301 on Free is still given (the queue keeps going), even if recording the day fails", t301.ok && ((await t301.clone().json()) as TicketJson).num === 301, String(t301.status));
    const shopsNoTable = await site("/api/admin/shops", cookieAdmin);
    check("the admin shop list still loads if recording isn't set up", shopsNoTable.ok, String(shopsNoTable.status));
    await localSql(readFileSync("migrations/0010_ticket_allowance.sql", "utf8").replace(/--[^\n]*\n/g, ""));
    // The phone retries the same ticket (same key): now the day is recorded, and only once.
    await join301();
    await new Promise((r) => setTimeout(r, 500));
    check("admin sees the shop passed 300 today", (await busyOf())?.days === 1);
    check("the same ticket 301 again counts once", ((await (await join301()).json()) as TicketJson).num === 301 && (await busyOf())?.days === 1);
    check("the counter page has the allowance note", (await (await site(`/q/${shopD.slug}/staff`, cookieD)).text()).includes("Pro has no daily limit."));
    await site("/api/app/account", cookieD, { method: "DELETE", body: JSON.stringify({ confirm: "DELETE" }) });

    // ---------- Abuse protection (D1): report a shop, clear waiting, turn a shop off and back on ----------
    const pub = (path: string, init: RequestInit = {}) => site(Q + path, "", init);
    const join = () => pub("/api/join", { method: "POST", headers: asPhone(), body: "{}" });
    const report = (body: unknown, ip: string) => pub("/api/report", { method: "POST", headers: { "CF-Connecting-IP": ip, "x-captcha-response": TOKEN }, body: JSON.stringify(body) });
    const reportPage = await (await pub("/report")).text();
    check("report page: the four reasons and the privacy line", ["It's fake or a scam", "The name or content is offensive", "It's spam", "Something else"].every((x) => reportPage.includes(x)) &&
      reportPage.includes("Don't type your name, phone number or other personal details.") && parses(scripts(reportPage)));
    check("the join page links to the report form", (await (await pub("")).text()).includes("Report this place"));
    const repIp = `10.8.${run.length}.${Date.now() % 250}`;
    const saved = await report({ reason: "fake", details: `smoke ${run}` }, repIp);
    check("a report is saved", saved.ok, `${saved.status} ${await saved.clone().text()}`);
    check("a report needs a known reason (400)", (await report({ reason: "nope" }, repIp)).status === 400);
    check("a 4th report from one device in a minute is refused (429)",
      (await report({ reason: "spam" }, repIp)).ok && (await report({ reason: "spam" }, repIp)).ok && (await report({ reason: "spam" }, repIp)).status === 429);
    // The limit is per shop: another counter of the same shop doesn't give a device 3 more.
    const otherQ = ((await (await site("/api/app/me", cookieA)).json()) as { workspaces: { id: string; queues: { slug: string }[] }[] })
      .workspaces.find((w) => w.id === WS)!.queues.map((q) => "/q/" + q.slug).find((x) => x !== Q);
    const reportAt = (q: string, ip: string) => site(q + "/api/report", "", { method: "POST", headers: { "CF-Connecting-IP": ip, "x-captcha-response": TOKEN }, body: JSON.stringify({ reason: "spam" }) });
    const ip2 = repIp + "7";
    check("the report limit is per shop, not per counter", !!otherQ && (await reportAt(Q, ip2)).ok && (await reportAt(otherQ, ip2)).ok && (await reportAt(Q, ip2)).ok &&
      (await reportAt(otherQ, ip2)).status === 429, String(otherQ));
    type Rep = { id: string; workspaceId: string; details: string; off: number } & Record<string, unknown>;
    const openReps = async () => ((await (await site("/api/admin/reports?state=open", cookieAdmin)).json()) as { reports: Rep[] }).reports;
    const mine = (await openReps()).find((r) => r.details === `smoke ${run}`);
    check("admin sees the report; nothing about the reporter is kept", !!mine && mine.workspaceId === WS && !Object.keys(mine).some((k) => /ip|email|phone|address|agent/i.test(k)), JSON.stringify(mine));
    check("owners can't see reports (404)", (await site("/api/admin/reports", cookieA)).status === 404);

    const w1 = (await (await join()).json()) as TicketJson, w2 = (await (await join()).json()) as TicketJson;
    await site(Q + "/api/buzz/" + w2.id, cookieA, { method: "POST" });
    check("a customer can't clear waiting (401)", (await pub("/api/clear-waiting", { method: "POST" })).status === 401);
    const cleared = await site(Q + "/api/clear-waiting", cookieA, { method: "POST" });
    const statusOfTicket = async (id: string) => ((await (await pub("/api/status/" + id)).json()) as { status: string }).status;
    check("clear waiting removes waiting tickets only", cleared.ok && ((await cleared.json()) as { removed: number }).removed >= 1 &&
      (await statusOfTicket(w1.id)) === "gone" && (await statusOfTicket(w2.id)) === "buzzing");

    const block = (reason: string, cookie = cookieAdmin) => adminPost(`/api/admin/shops/${WS}/block`, { reason }, cookie);
    check("an owner can't turn shops off (404)", (await block("x", cookieA)).status === 404);
    check("turning off needs a reason (400)", (await block("  ")).status === 400);
    const tv = new Socket("/ws/display", "");
    await tv.opened;
    check("admin turns the shop off", (await block(`smoke fake shop ${run}`)).ok);
    // (A server-side close takes ~10 s to arrive under wrangler dev.)
    check("off: a TV that was live is disconnected", await Promise.race([tv.closed.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 15_000))]));
    check("turning off twice is refused (409)", (await block("again")).status === 409);
    const meA = (await (await site("/api/app/me", cookieA)).json()) as { workspaces: { id: string; blocked: boolean }[] };
    check("the owner's dashboard knows the shop is off", meA.workspaces.find((w) => w.id === WS)?.blocked === true);
    const joinPageOff = await pub("");
    check("off: the join page says unavailable (403) with the report link", joinPageOff.status === 403 && (await joinPageOff.text()).includes("This page is unavailable.") );
    const offJoin = await join();
    check("off: taking a number is refused", offJoin.status === 403 && ((await offJoin.json()) as { error: string }).error === "unavailable");
    for (const [what, r] of [
      ["the ticket page", await pub("/t/" + w2.id)], ["a ticket's status", await pub("/api/status/" + w2.id)], ["the display screen", await pub("/display")],
      ["the display's live connection", await pub("/ws/display")], ["the counter page (owner)", await site(Q + "/staff", cookieA)], ["the queue list (owner)", await site(Q + "/api/state", cookieA)],
      ["the poster (owner)", await site(Q + "/qr", cookieA)],
    ] as const) check(`off: ${what} is refused (403)`, r.status === 403, String(r.status));
    check("off: Aqona's admins can still open the counter page", (await site(Q + "/staff", cookieAdmin)).status === 200);
    check("off: menu photos are refused (404)", (await fetch(B + MENU_URL)).status === 404);
    check("off: promo photos are refused (404)", (await fetch(B + PROMO_URL)).status === 404);
    const adminPhoto = await site(MENU_URL, cookieAdmin);
    check("off: Aqona's admins can still see menu photos, never cached", adminPhoto.status === 200 && (adminPhoto.headers.get("Cache-Control") ?? "").includes("no-store"));
    const offPage = await (await pub("")).text();
    check("off: the unavailable page checks back by itself (so it recovers when the shop is on again)", offPage.includes("location.reload") && parses(scripts(offPage)));
    // Another server whose cached address lookup still says "on" (up to 30 s): the queue itself knows it's off.
    await localSql(`delete from shop_block where workspace_id = '${WS_SQL}'`);
    await new Promise((r) => setTimeout(r, 31_000)); // the cached lookup (30 s) now says "on", as on another server
    check("off, stale lookup: the queue itself refuses calls", (await pub("/api/status/" + w2.id)).status === 403 && (await join()).status === 403);
    check("off, stale lookup: the join page says unavailable", (await pub("")).status === 403);
    const late = new Socket("/ws/display", "");
    check("off, stale lookup: a new live connection is refused", await late.opened.then(() => false, () => true));
    check("off, stale lookup: Aqona's admins still get in", (await site(Q + "/api/state", cookieAdmin)).ok);
    await localSql(`insert into shop_block (workspace_id, reason, blocked_by, blocked_at) values ('${WS_SQL}', 'smoke', 'smoke', ${Date.now()})`);
    check("off: the report form still works", (await pub("/report")).ok && (await report({ reason: "other", details: "still there" }, repIp + "9")).ok);
    check("reports show the shop is off", (await openReps()).find((r) => r.details === `smoke ${run}`)?.off === 1);
    check("admin turns the shop back on", (await adminPost(`/api/admin/shops/${WS}/unblock`, {})).ok);
    check("on again: taking a number works", (await join()).ok);
    // D5/D7: remove one menu photo or promo without turning the shop off.
    type Pics = { menu: { id: string; url: string; thumbUrl: string }[]; promos: { id: string; url: string; thumbUrl: string }[]; promoLimit: number };
    const pics = async () => (await (await site("/api/admin/shops/" + WS, cookieAdmin)).json()) as Pics;
    const picsBefore = await pics();
    check("admin sees the shop's menu photos and promos", picsBefore.menu.length > 0 && picsBefore.promos.length > 0 && typeof picsBefore.promoLimit === "number", JSON.stringify(picsBefore));
    const removePic = (kind: string, id: string, reason = "smoke removal", cookie = cookieAdmin) => adminPost(`/api/admin/shops/${WS}/${kind}/${id}/remove`, { reason }, cookie);
    check("owners can't use the admin photo removal (404)", (await removePic("menu", picsBefore.menu[0]!.id, "x", cookieA)).status === 404);
    check("admin photo removal needs a reason (400)", (await removePic("menu", picsBefore.menu[0]!.id, "  ")).status === 400);
    check("admin removing a made-up photo -> 404", (await removePic("menu", "0123456789ab")).status === 404);
    check("admin removing a menu photo through the promo list -> 404", (await removePic("promo", picsBefore.menu[0]!.id)).status === 404);
    check("admin removes a menu photo; its file is gone", (await removePic("menu", picsBefore.menu[0]!.id)).ok && (await fetch(B + picsBefore.menu[0]!.url)).status === 404);
    check("admin removes a promo; both files are gone", (await removePic("promo", picsBefore.promos[0]!.id)).ok &&
      (await fetch(B + picsBefore.promos[0]!.url)).status === 404 && (await fetch(B + picsBefore.promos[0]!.thumbUrl)).status === 404);
    const picsAfter = await pics();
    check("the removed photos left the lists, the others stayed", picsAfter.menu.length === picsBefore.menu.length - 1 && picsAfter.promos.length === picsBefore.promos.length - 1 &&
      !picsAfter.menu.some((x) => x.id === picsBefore.menu[0]!.id) && !picsAfter.promos.some((x) => x.id === picsBefore.promos[0]!.id));
    check("the shop stays on after photo removals", (await join()).ok);
    const hist = ((await (await site("/api/admin/shops/" + WS, cookieAdmin)).json()) as { blockHistory: { action: string; reason: string }[]; shop: { off: boolean } });
    check("the switch history shows off then on, with the reason", hist.shop.off === false && hist.blockHistory[0]?.action === "on" && hist.blockHistory[1]?.action === "off" && hist.blockHistory[1]?.reason === `smoke fake shop ${run}`);
    check("mark handled moves a report to handled", (await adminPost(`/api/admin/reports/${mine!.id}/handled`, {})).ok &&
      ((await (await site("/api/admin/reports?state=handled", cookieAdmin)).json()) as { reports: Rep[] }).reports.some((r) => r.id === mine!.id) &&
      (await adminPost(`/api/admin/reports/${mine!.id}/handled`, {})).status === 404);

    await site("/api/app/account", cookieAdmin, { method: "DELETE", body: JSON.stringify({ confirm: "DELETE" }) });
  }
}

// ---------- PayMongo webhook (needs PAYMONGO_WEBHOOK_SECRET in the environment and the same in the dev server's) ----------
// The dev server runs without PAYMONGO_SECRET_KEY, so nothing here reaches PayMongo itself.
const HOOK_SECRET = process.env.PAYMONGO_WEBHOOK_SECRET ?? "";
if (!HOOK_SECRET) console.log("SKIP PayMongo webhook checks: set PAYMONGO_WEBHOOK_SECRET for both npm run dev and the smoke test");
else {
  const hookRef = `subs_smoke_${run}`;
  await localSql(`insert into billing_subscription (id, workspace_id, provider, provider_ref, plan, cycle, status, cancel_at_period_end, starts_at, created_by, created_at, updated_at) values (lower(hex(randomblob(16))), '${WS_SQL}', 'paymongo', '${hookRef}', 'pro', 'month', 'pending', 0, ${Date.now()}, 'smoke', ${Date.now()}, ${Date.now()})`);
  const hook = (body: string, sig?: string) => fetch(B + "/api/billing/webhook/paymongo", { method: "POST", headers: { "Content-Type": "application/json", ...(sig === undefined ? {} : { "Paymongo-Signature": sig }) }, body });
  const signed = (body: string, secret = HOOK_SECRET) => { const t = String(Math.floor(Date.now() / 1000)); return `t=${t},te=${createHmac("sha256", secret).update(t + "." + body).digest("hex")},li=`; };
  const event = (id: string, type: string, data: unknown) => JSON.stringify({ data: { id, type: "event", attributes: { type, livemode: false, created_at: Math.floor(Date.now() / 1000), data } } });
  const invoice = (id: string, ref = hookRef, status = "paid") => ({ id, type: "invoice", attributes: { amount: 29900, currency: "PHP", resource_id: ref, status } });
  const send = async (body: string) => { const r = await hook(body, signed(body)); return { status: r.status, body: (await r.json().catch(() => ({}))) as { result?: string; used?: boolean } }; };
  const paid1 = event(`evt_a_${run}`, "subscription.invoice.paid", invoice(`inv_1_${run}`));
  check("webhook without a signature is refused (401)", (await hook(paid1)).status === 401);
  check("webhook with a wrong signature is refused (401)", (await hook(paid1, signed(paid1, "whsk_wrong"))).status === 401);
  check("webhook signed for another body is refused (401)", (await hook(paid1, signed(paid1 + " "))).status === 401);
  check("bad signature changed nothing", (await billing()).state.status === "free");
  check("signed but not JSON (400)", (await send("not json")).status === 400);
  const old = (body: string) => { const t = String(Math.floor(Date.now() / 1000) - 3600); return `t=${t},te=${createHmac("sha256", HOOK_SECRET).update(t + "." + body).digest("hex")},li=`; };
  check("a correctly signed but hour-old notice is refused (401)", (await hook(paid1, old(paid1))).status === 401);
  const liveBody = JSON.stringify({ data: { id: `evt_l_${run}`, type: "event", attributes: { type: "subscription.invoice.paid", livemode: true, created_at: Math.floor(Date.now() / 1000), data: invoice(`inv_l_${run}`) } } });
  check("a live-mode notice to a test-mode site is ignored", (await send(liveBody)).body.used === false && (await billing()).state.status === "free");
  check("an event we don't use is accepted and ignored", (await send(event(`evt_x_${run}`, "payment.paid", { id: "pay_1", type: "payment", attributes: {} }))).body.used === false);
  check("a paid invoice for a subscription we don't know is ignored", (await send(event(`evt_u_${run}`, "subscription.invoice.paid", invoice("inv_u", "subs_unknown")))).body.result === "unknown");
  check("first paid invoice: applied", (await send(paid1)).body.result === "applied");
  const h1 = await billing();
  check("first paid invoice: the shop is on Pro with auto-renew", h1.state.plan === "pro" && h1.state.status === "active" && h1.current?.status === "active" && !h1.current.cancelAtPeriodEnd);
  check("the same event again counts once", (await send(paid1)).body.result === "duplicate");
  check("the same invoice in another event counts once", (await send(event(`evt_b_${run}`, "subscription.invoice.paid", invoice(`inv_1_${run}`)))).body.result === "duplicate");
  const mine = (b: BillingJson) => b.payments.filter((x) => x.method === "paymongo");
  check("one PayMongo payment recorded", mine(await billing()).length === 1);
  const testNote = ((await (await site("/api/app/billing?workspaceId=" + WS, cookieA)).json()) as { payments: { method: string; note: string | null }[] }).payments.find((x) => x.method === "paymongo")?.note ?? "";
  check("a payment with a test key is marked as test mode", testNote.includes("test mode"), testNote);
  check("a renewal notice leaves auto-renew alone when it's on", (await send(event(`evt_c_${run}`, "subscription.invoice.created", invoice(`inv_2_${run}`, hookRef, "draft")))).body.result === "applied" && (await billing()).current?.status === "active");
  const noticeAt = localRows<{ n: number | null }>(`select renewal_notice_at as n from billing_subscription where provider_ref = '${hookRef}'`)[0]!.n;
  check("the renewal notice is remembered (a cancel after it stops PayMongo at once)", typeof noticeAt === "number" && noticeAt > 0, String(noticeAt));
  check("renewal failed: past due", (await send(event(`evt_d_${run}`, "subscription.invoice.payment_failed", invoice(`inv_2_${run}`, hookRef, "open")))).body.result === "applied" && (await billing()).current?.status === "past_due");
  check("renewal paid: active, next month added after the first", (await send(event(`evt_e_${run}`, "subscription.invoice.paid", invoice(`inv_2_${run}`)))).body.result === "applied" && await (async () => {
    const b = await billing(), ps = mine(b).sort((x, y) => x.startsAt - y.startsAt);
    return b.current?.status === "active" && ps.length === 2 && ps[1]!.startsAt === (b.payments as unknown as { endsAt: number; method: string; startsAt: number }[]).filter((x) => x.method === "paymongo").sort((x, y) => x.startsAt - y.startsAt)[0]!.endsAt;
  })());
  // A plan change, then Cancel auto-renew, then Turn auto-renew back on: the owner gets their current plan back.
  await localSql(`update billing_subscription set next_plan = 'max', next_cycle = 'year' where provider_ref = '${hookRef}'`);
  check("a coming plan change shows in Billing", (await billing()).scheduled?.plan === "max");
  let mark = pmCalls.length;
  check("cancel auto-renew with a change coming: accepted", (await billPost("/cancel", { workspaceId: WS })).ok);
  check("...PayMongo goes back to the current plan and the change is dropped", pmCalls.slice(mark).includes(`PUT /v1/subscriptions/${hookRef}/plan`) &&
    !pmCalls.slice(mark).includes(`POST /v1/subscriptions/${hookRef}/cancel`) && (await billing()).current?.cancelAtPeriodEnd === true, JSON.stringify(pmCalls.slice(mark)));
  check("turning auto-renew back on keeps the current plan (the change doesn't come back)", (await billPost("/resume", { workspaceId: WS })).ok && await (async () => {
    const b = await billing();
    return b.scheduled === null && b.current?.plan === "pro" && b.current.cancelAtPeriodEnd === false;
  })());
  // After PayMongo announced the next charge, a cancel can't wait for another notice: it stops PayMongo at once.
  await send(event(`evt_n_${run}`, "subscription.invoice.created", invoice(`inv_3_${run}`, hookRef, "draft")));
  mark = pmCalls.length;
  check("cancel after PayMongo's renewal notice stops it at PayMongo at once", (await billPost("/cancel", { workspaceId: WS })).ok &&
    pmCalls.slice(mark).includes(`POST /v1/subscriptions/${hookRef}/cancel`) && (await billing()).current === null, JSON.stringify(pmCalls.slice(mark)));
  check("...the paid time stays", (await billing()).state.plan === "pro");
  check("cancelled at PayMongo: cancelled here", (await send(event(`evt_f_${run}`, "subscription.updated", { id: hookRef, type: "subscription", attributes: { status: "cancelled" } }))).body.result === "applied" && (await billing()).current === null);
  // The hourly check: a cancelled auto-renew whose charge is under 36 hours away is stopped at PayMongo even
  // without PayMongo's notice; one further away is left for later.
  const seedMarked = async (ref: string, endsIn: number) => {
    await localSql(`insert into billing_subscription (id, workspace_id, provider, provider_ref, plan, cycle, status, cancel_at_period_end, starts_at, created_by, created_at, updated_at) values ('${ref}', '${WS_SQL}', 'paymongo', '${ref}', 'pro', 'month', 'active', 1, ${Date.now() - 864e5}, 'smoke', ${Date.now() - 864e5}, ${Date.now() - 864e5})`);
    await localSql(`insert into plan_period (id, workspace_id, plan, cycle, starts_at, ends_at, amount_php, method, subscription_id, reference, recorded_by, created_at) values ('p-${ref}', '${WS_SQL}', 'pro', 'month', ${Date.now() - 864e5}, ${Date.now() + endsIn}, 299, 'paymongo', '${ref}', 'inv-${ref}', 'paymongo', ${Date.now()})`);
  };
  const soonRef = `subs_soon_${run}`, laterRef = `subs_later_${run}`;
  await seedMarked(soonRef, 10 * 3_600_000); await seedMarked(laterRef, 10 * 86_400_000);
  // Unpaid checkouts: the hourly check asks PayMongo about those older than an hour.
  const seedPending = (ref: string, age: number) => localSql(`insert into billing_subscription (id, workspace_id, provider, provider_ref, plan, cycle, status, cancel_at_period_end, starts_at, created_by, created_at, updated_at) values ('${ref}', '${WS_SQL}', 'paymongo', '${ref}', 'pro', 'month', 'pending', 0, ${Date.now() - age}, 'smoke', ${Date.now() - age}, ${Date.now() - age})`);
  const droppedRef = `subs_dropped_${run}`, waitingRef = `subs_waiting_${run}`, freshRef = `subs_dropped_fresh_${run}`;
  await seedPending(droppedRef, 25 * 3_600_000); await seedPending(waitingRef, 2 * 3_600_000); await seedPending(freshRef, 10 * 60_000);
  // A renewal due two hours ago with nothing recorded: the hourly check reads it from PayMongo.
  const lateRef = `subs_late_${run}`;
  await seedMarked(lateRef, -2 * 3_600_000);
  await localSql(`update billing_subscription set cancel_at_period_end = 0, next_charge_at = ${Date.now() - 2 * 3_600_000} where id = '${lateRef}'`);
  mark = pmCalls.length;
  const cron = await fetch(B + "/__scheduled?cron=17+*+*+*+*");
  if (cron.status === 404) { console.log("FAIL hourly check: run the dev server with --test-scheduled (npm run dev does)"); fails++; }
  else {
    const statusOf = async (ref: string) => (await billing()).subscriptions.find((x) => x.id === ref)?.status;
    check("hourly check: a cancelled auto-renew charged within 36 hours is stopped at PayMongo", pmCalls.slice(mark).includes(`POST /v1/subscriptions/${soonRef}/cancel`) && (await statusOf(soonRef)) === "canceled", JSON.stringify(pmCalls.slice(mark)));
    check("hourly check: one charged in 10 days is left alone", !pmCalls.slice(mark).some((c) => c.includes(laterRef)) && (await statusOf(laterRef)) === "active");
    check("hourly check: a checkout PayMongo dropped is closed here", (await statusOf(droppedRef)) === "canceled");
    check("hourly check: a checkout PayMongo still waits on stays open", pmCalls.slice(mark).includes(`GET /v1/subscriptions/${waitingRef}`) && (await statusOf(waitingRef)) === "pending");
    const lateRecorded = ((await billing()).payments as unknown as { reference: string | null }[]).some((x) => x.reference === "inv_" + lateRef);
    check("hourly check: a renewal whose notice was lost is read from PayMongo and recorded", lateRecorded && (await statusOf(lateRef)) === "active");
    check("hourly check: a checkout under an hour old isn't asked about yet", !pmCalls.slice(mark).some((c) => c.includes(freshRef)) && (await statusOf(freshRef)) === "pending");
  }
  await localSql(`update billing_subscription set status = 'canceled' where id in ('${laterRef}', '${waitingRef}', '${freshRef}', '${lateRef}')`);
  // A first payment recorded once but cut short before its status was saved: PayMongo's retry finishes it.
  const retryRef = `subs_retry_${run}`, retryId = `retry-${run}`;
  await localSql(`insert into billing_subscription (id, workspace_id, provider, provider_ref, plan, cycle, status, cancel_at_period_end, starts_at, created_by, created_at, updated_at) values ('${retryId}', '${WS_SQL}', 'paymongo', '${retryRef}', 'pro', 'month', 'pending', 0, ${Date.now()}, 'smoke', ${Date.now()}, ${Date.now()})`);
  await localSql(`insert into plan_period (id, workspace_id, plan, cycle, starts_at, ends_at, amount_php, method, subscription_id, reference, recorded_by, created_at) values ('p-retry-${run}', '${WS_SQL}', 'pro', 'month', ${Date.now()}, ${Date.now() + 30 * 86_400_000}, 299, 'paymongo', '${retryId}', 'inv_r_${run}', 'paymongo', ${Date.now()})`);
  check("a retried first payment counts once and still turns auto-renew on", (await send(event(`evt_r_${run}`, "subscription.invoice.paid", invoice(`inv_r_${run}`, retryRef)))).body.result === "duplicate" &&
    (await billing()).subscriptions.find((x) => x.id === retryId)?.status === "active");
  await send(event(`evt_r2_${run}`, "subscription.updated", { id: retryRef, type: "subscription", attributes: { status: "cancelled" } }));

  // A paid subscription, its next charge 20 days away.
  const ordRef = `subs_order_${run}`;
  await localSql(`insert into billing_subscription (id, workspace_id, provider, provider_ref, plan, cycle, status, cancel_at_period_end, starts_at, created_by, created_at, updated_at, next_charge_at) values ('${ordRef}', '${WS_SQL}', 'paymongo', '${ordRef}', 'pro', 'month', 'active', 0, ${Date.now()}, 'smoke', ${Date.now()}, ${Date.now()}, ${Date.now() + 20 * 86_400_000})`);
  await localSql(`insert into plan_period (id, workspace_id, plan, cycle, starts_at, ends_at, amount_php, method, subscription_id, reference, recorded_by, created_at) values ('p-o1-${run}', '${WS_SQL}', 'pro', 'month', ${Date.now()}, ${Date.now() + 20 * 86_400_000}, 299, 'paymongo', '${ordRef}', 'inv_o1_${run}', 'paymongo', ${Date.now()})`);
  // A notice about an invoice that's already paid (late, or sent again) announces nothing: auto-renew can still be turned back on.
  await send(event(`evt_o1_${run}`, "subscription.invoice.finalized", invoice(`inv_o1_${run}`, ordRef, "open")));
  mark = pmCalls.length;
  check("a late notice for a paid invoice: cancel still waits, and auto-renew can be turned back on",
    (await billPost("/cancel", { workspaceId: WS })).ok && (await billing()).current?.cancelAtPeriodEnd === true && !pmCalls.slice(mark).some((c) => c.includes(ordRef)) &&
    (await billPost("/resume", { workspaceId: WS })).ok && (await billing()).current?.cancelAtPeriodEnd === false, JSON.stringify(pmCalls.slice(mark)));
  // A renewal at the new plan's price recorded once but cut short before the plan switched: the retry switches it.
  await localSql(`update billing_subscription set next_plan = 'max', next_cycle = 'month' where id = '${ordRef}'`);
  await localSql(`insert into plan_period (id, workspace_id, plan, cycle, starts_at, ends_at, amount_php, method, subscription_id, reference, recorded_by, created_at) values ('p-o2-${run}', '${WS_SQL}', 'max', 'month', ${Date.now() + 20 * 86_400_000}, ${Date.now() + 50 * 86_400_000}, 999, 'paymongo', '${ordRef}', 'inv_o2_${run}', 'paymongo', ${Date.now()})`);
  const maxInvoice = { id: `inv_o2_${run}`, type: "invoice", attributes: { amount: 99900, currency: "PHP", resource_id: ordRef, status: "paid" } };
  check("a retried renewal still switches to the new plan", (await send(event(`evt_o2_${run}`, "subscription.invoice.paid", maxInvoice))).body.result === "duplicate" && await (async () => {
    const b = await billing();
    return b.current?.id === ordRef && b.current.plan === "max" && b.scheduled === null;
  })());
  // A failed renewal still being retried can be stopped.
  await send(event(`evt_o3_${run}`, "subscription.invoice.payment_failed", invoice(`inv_o3_${run}`, ordRef, "open")));
  mark = pmCalls.length;
  check("a past-due auto-renew can be stopped: cancelled at PayMongo at once", (await billing()).current?.status === "past_due" &&
    (await billPost("/cancel", { workspaceId: WS })).ok && pmCalls.slice(mark).includes(`POST /v1/subscriptions/${ordRef}/cancel`) &&
    (await billing()).subscriptions.find((x) => x.id === ordRef)?.status === "canceled", JSON.stringify(pmCalls.slice(mark)));
  // PayMongo not answering at all (no reply) gives the same clear message as an error reply. (Its renewal notice
  // came, so Cancel calls PayMongo at once.)
  const goneRef = `subs_gone_${run}`;
  await localSql(`insert into billing_subscription (id, workspace_id, provider, provider_ref, plan, cycle, status, cancel_at_period_end, starts_at, created_by, created_at, updated_at, renewal_notice_at) values ('${goneRef}', '${WS_SQL}', 'paymongo', '${goneRef}', 'pro', 'month', 'active', 0, ${Date.now()}, 'smoke', ${Date.now()}, ${Date.now()}, ${Date.now()})`);
  const goneCancel = await billPost("/cancel", { workspaceId: WS });
  check("PayMongo not answering at all: 502 with a clear message", goneCancel.status === 502 && ((await goneCancel.json()) as { error?: string }).error?.includes("couldn't reach PayMongo") === true, String(goneCancel.status));
  await localSql(`update billing_subscription set status = 'canceled' where id = '${goneRef}'`);
}

// ---------- Taglish for customers (D2): the counter's language, and each ticket's own ----------
{
  const setLang = (language: unknown) => site(Q + "/api/settings", cookieA, { method: "POST", body: JSON.stringify({ language }) });
  check("a bad counter language is refused (400)", (await setLang("xx")).status === 400);
  check("the owner sets the counter to Taglish", (await setLang("fil")).ok);
  check("customers' pages learn the counter's language", (await (await site(Q)).text()).includes('"language":"fil"'));
  check("the TV learns it too", ((await (await site(Q + "/api/display")).json()) as { language: string }).language === "fil");
  check("the TV page starts in Taglish", (await (await site(Q + "/display")).text()).includes(`let LANG = "fil" === 'fil'`));
  check("the report page starts in Taglish", (await (await site(Q + "/report")).text()).includes(`|| ("fil" === 'fil'`));
  const tk = (await (await post("/api/join", { lang: "en" })).json()) as TicketJson;
  const langOf = (lang: unknown) => site(Q + "/api/lang/" + tk.id, "", { method: "POST", body: JSON.stringify({ lang }) });
  check("a customer switches their ticket to Taglish", (await langOf("fil")).ok);
  check("a bad ticket language is refused (400)", (await langOf("de")).status === 400);
  check("an unknown ticket's language can't be set (400)", (await site(Q + "/api/lang/000000000000", "", { method: "POST", body: JSON.stringify({ lang: "fil" }) })).status === 400);
  check("back to English", (await setLang("en")).ok && (await (await site(Q)).text()).includes('"language":"en"'));
}

// ---------- strict script policy: every page's scripts carry this response's nonce ----------
const lastTicket = await postJson<TicketJson>("/api/join", {});
for (const [what, path, cookie] of [["home", "/", ""], ["login", "/login", ""], ["join page", Q, ""], ["ticket page", Q + "/t/" + lastTicket.id, ""],
  ["display", Q + "/display", ""], ["report form", Q + "/report", ""], ["counter page", Q + "/staff", cookieA], ["poster", Q + "/qr", cookieA],
  ["dashboard", "/app", cookieA]] as const) {
  const r = await site(path, cookie);
  const nonce = (r.headers.get("Content-Security-Policy") ?? "").match(/'nonce-([A-Za-z0-9+/=]+)'/)?.[1];
  // Data blocks (JSON-LD) aren't run, so they carry no nonce.
  const tags = [...(await r.text()).matchAll(/<script\b[^>]*>/g)].map((m) => m[0]).filter((t) => !t.includes("application/ld+json"));
  check(`${what}: script policy with a nonce, and every script tag carries it`, !!nonce && tags.length > 0 && tags.every((t) => t.includes(`nonce="${nonce}"`)), JSON.stringify({ nonce, tags: tags.slice(0, 3) }));
}
const n1 = (await site("/login")).headers.get("Content-Security-Policy"), n2 = (await site("/login")).headers.get("Content-Security-Policy");
check("each page response gets a new nonce", !!n1 && n1 !== n2);
check("API answers don't get the page script policy", !/script-src/.test((await site("/api/app/me", cookieA)).headers.get("Content-Security-Policy") ?? ""));

// ---------- deleting ----------
const meA = await(await site("/api/app/me", cookieA)).json() as { workspaces: { queues: { id: string }[] }[] };
const queueId = meA.workspaces[0]!.queues[0]!.id;
const last = await postJson<TicketJson>("/api/join", {});
const phone = new Socket("/ws/t/" + last.id, "");
await phone.opened;
await phone.next(isStatus());
check("another shop's owner can't delete the queue", (await site("/api/app/queues/" + queueId, cookieB, { method: "DELETE" })).status === 403);
check("owner deletes the queue", (await site("/api/app/queues/" + queueId, cookieA, { method: "DELETE" })).ok);
check("connected phones are told the queue was closed", (await phone.next<StatusMsg>(isStatus("closed"))).status === "closed");
// (The page closes its own connection on "gone"; a server-side close takes ~10 s to finish under wrangler dev.)
phone.close();
check("deleted queue's address -> 404", (await site(Q)).status === 404);
check("deleted queue's API -> 404 (phones stop retrying)", (await site(Q + "/api/status/" + last.id)).status === 404);
// Printed QR codes point at the address forever, so a deleted queue's address is never given to someone else.
const cookieC = await devLogin(`smoke-c-${run}@example.com`, B);
const onboardC = await (await site("/api/app/onboard", cookieC, { method: "POST", body: JSON.stringify({ businessName: `Smoke Shop ${run}`, wifi: { ssid: "Smoke-Onb", pass: "milktea123", stable: true } }) })).json() as { slug: string };
check("a deleted queue's address is never reused", !!onboardC.slug && `/q/${onboardC.slug}` !== Q, JSON.stringify(onboardC));
check("Wi-Fi typed at onboarding is on the new shop's poster", (await (await site(`/q/${onboardC.slug}/qr`, cookieC)).text()).includes("WIFI:T:WPA;S:Smoke-Onb;P:milktea123;;"));
{
  // A shop left with no counter (its setup failed, or its only counter was deleted): the owner sets one up again.
  const meC = await (await site("/api/app/me", cookieC)).json() as { workspaces: { id: string; queues: { id: string }[] }[] };
  const wsC = meC.workspaces[0]!;
  await site("/api/app/queues/" + wsC.queues[0]!.id, cookieC, { method: "DELETE" });
  const again = await site("/api/app/queues", cookieC, { method: "POST", body: JSON.stringify({ workspaceId: wsC.id, name: `Smoke Shop ${run}` }) });
  const made = await again.json() as { slug?: string };
  check("a shop with no counter sets one up again, and it serves customers", again.ok && !!made.slug && (await site(`/q/${made.slug}`)).ok, JSON.stringify(made));
}
await site("/api/app/account", cookieC, { method: "DELETE", body: JSON.stringify({ confirm: "DELETE" }) });
check("account delete needs DELETE typed", (await site("/api/app/account", cookieA, { method: "DELETE", body: JSON.stringify({ confirm: "yes" }) })).status === 400);
// B's shop has a subscription this build can't reach (added in the billing checks): deleting must not leave it renewing.
const delDown = await site("/api/app/account", cookieB, { method: "DELETE", body: JSON.stringify({ confirm: "DELETE" }) });
check("account delete is refused with a message while PayMongo can't stop auto-renew (409)", delDown.status === 409 && ((await delDown.json()) as { error?: string }).error?.startsWith("We couldn't stop your plan's auto-renew") === true, String(delDown.status));
check("...and the account still works", (await site("/api/app/me", cookieB)).ok);
await localSql(`update billing_subscription set status = 'canceled' where provider = 'paymongo' and provider_ref = 'subs_down_${run}'`);
for (const [who, c] of [["A", cookieA], ["B", cookieB]] as const) {
  check(`account ${who} deleted`, (await site("/api/app/account", c, { method: "DELETE", body: JSON.stringify({ confirm: "DELETE" }) })).ok);
  check(`account ${who}'s session no longer works`, (await site("/api/app/me", c)).status === 401);
}
check("deleting the account deletes its menu photos (404)", (await fetch(B + MENU_URL)).status === 404);
// Payment records are kept for bookkeeping when a shop is deleted (the shop itself, queues and tickets are gone).
const keptPeriods = localRows<{ n: number }>(`select count(*) as n from plan_period where workspace_id = '${WS_SQL}'`)[0]!.n;
check("deleting the account keeps the shop's payment records", keptPeriods > 0, String(keptPeriods));
const leftRenewing = localRows<{ n: number }>(`select count(*) as n from billing_subscription where workspace_id = '${WS_SQL}'`)[0]!.n;
check("deleting the account removes its subscriptions", leftRenewing === 0, String(leftRenewing));

console.log(fails ? `\n${fails} FAILED, ${passes} passed` : `\n${passes} checks, ALL PASSED`);
fakePayMongo.close();
process.exit(fails ? 1 : 0);
