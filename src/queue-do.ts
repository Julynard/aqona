// One Durable Object = one shop's queue. It stores the queue in its built-in SQLite database,
// holds the live connections of staff screens and customer phones, sends lock-screen pushes,
// and runs the automatic daily reset with a Durable Object alarm.

import { DurableObject } from "cloudflare:workers";
import { ADMIN_HEADER, QueueCore, isAction, isPushEndpoint, MAX_TICKETS_PER_DAY, offRefuses, pushPayload, queueGate } from "./queue-core.ts";
import type { Meta, Ticket } from "./queue-core.ts";
import { sendPush } from "./push.ts";
import { latestInOrder } from "./push-order.ts";
import type { VapidKeys } from "./push.ts";
import { localDate, mergeDay } from "./reports.ts";
import { ACTIONS_LOGGED, ACTOR_HEADER, EVENT_DATES, decodeActor } from "./activity.ts";
import { nextWindowsPlan, parseLimitHeader, WINDOWS_HEADER } from "./windows.ts";
import { parseWordsHeader, WORDS_HEADER } from "./place-kind.ts";
import type { EventKind, LogEvent } from "./activity.ts";
import type { DaySummary } from "./reports.ts";

const POLL_ONLINE_MS = 25_000; // phone counts as "page open" if it polled this recently (fallback mode)
const MAX_BODY = 10_000;
// Live connections anyone can open. Every queue change is sent down each one, so junk connections
// would slow Notify for the whole shop. A ticket needs 1 (a second tab or a reconnect can briefly make 2);
// a shop needs a TV or two.
const MAX_SOCKETS_PER_TICKET = 3;
const MAX_DISPLAY_SOCKETS = 10;
const DAYS_KEPT = 400; // Reports go back about a year
// A phone's page opening or closing reaches the staff screens at most once in this time. After a deploy a full
// counter's 999 phones reconnect within seconds; the whole list for each of them was about 170 MB per staff screen.
const PRESENCE_MS = 1000;

const json = (obj: unknown, status = 200): Response => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (text.length > MAX_BODY) return null;
  try {
    const v: unknown = JSON.parse(text || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { return null; }
}

function newId(): string {
  return [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class QueueDO extends DurableObject<Env> {
  sql: SqlStorage;
  core: QueueCore;
  lastSeen = new Map<string, number>(); // ticket id -> last poll time (memory only)
  #alerts = latestInOrder(); // one lock-screen alert at a time per ticket, in Notify order (src/push-order.ts)
  deleted = false; // set by /internal/wipe: the queue was deleted and its storage cleared
  initialized: boolean; // false until /internal/init has saved this queue's state
  #presenceTimer: ReturnType<typeof setTimeout> | null = null;
  off: boolean; // Aqona turned the shop off (set by /internal/off, cleared by /internal/on)

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, data TEXT NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    // One row per past day (shop's local date), for Reports. Kept for about a year.
    this.sql.exec("CREATE TABLE IF NOT EXISTS days (date TEXT PRIMARY KEY, data TEXT NOT NULL)");
    // Activity log: who did what, by the shop's local date. Ticket numbers only, never names.
    this.sql.exec("CREATE TABLE IF NOT EXISTS events (at INTEGER NOT NULL, date TEXT NOT NULL, kind TEXT NOT NULL, num INTEGER, actor TEXT NOT NULL DEFAULT '')");
    this.sql.exec("CREATE INDEX IF NOT EXISTS events_date ON events (date, at)");
    // The serving window a Notify called to (added 2026-12-14; older queues get the column here).
    if (!this.sql.exec<{ name: string }>("PRAGMA table_info(events)").toArray().some((c) => c.name === "place")) {
      this.sql.exec("ALTER TABLE events ADD COLUMN place TEXT NOT NULL DEFAULT ''");
    }
    const tickets = this.sql.exec<{ data: string }>("SELECT data FROM tickets").toArray().map((r) => JSON.parse(r.data) as Ticket);
    const metaRow = this.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'state'").toArray()[0];
    this.core = new QueueCore({ tickets, meta: metaRow ? (JSON.parse(metaRow.v) as Meta) : {} });
    this.initialized = !!metaRow;
    this.off = this.sql.exec("SELECT v FROM meta WHERE k = 'off'").toArray().length > 0;

    // Phones send "ping" every 30s to keep the connection alive; answered without waking this object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      if (!this.initialized) { await ctx.storage.deleteAlarm(); return; }
      const now = Date.now();
      this.#applyReset(this.core.autoResetIfDue(now));
      this.#applyExpiry(this.core.expireClaims(now));
      await this.#syncAlarm();
    });
  }

  // ---------- storage ----------
  #save(): void {
    if (this.deleted) return; // e.g. a push that finishes after the queue was deleted
    const c = this.core.takeChanges();
    if (c.clearAll) this.sql.exec("DELETE FROM tickets");
    for (const id of c.del) this.sql.exec("DELETE FROM tickets WHERE id = ?", id);
    for (const t of c.put) this.sql.exec("INSERT OR REPLACE INTO tickets (id, data) VALUES (?, ?)", t.id, JSON.stringify(t));
    if (c.meta) this.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('state', ?)", JSON.stringify(c.meta));
    for (const d of c.days) {
      // Two resets on one date (e.g. "Start new day now" at noon) add up into one day.
      const old = this.sql.exec<{ data: string }>("SELECT data FROM days WHERE date = ?", d.date).toArray()[0];
      const day = old ? mergeDay(JSON.parse(old.data) as DaySummary, d) : d;
      this.sql.exec("INSERT OR REPLACE INTO days (date, data) VALUES (?, ?)", d.date, JSON.stringify(day));
    }
    if (c.days.length) this.sql.exec("DELETE FROM days WHERE date < ?", new Date(Date.now() - DAYS_KEPT * 86_400_000).toISOString().slice(0, 10));
  }

  /** Add a line to the Activity log. */
  #log(kind: EventKind, num: number | null, actor = "", at = Date.now(), place = ""): void {
    if (this.deleted) return;
    this.sql.exec("INSERT INTO events (at, date, kind, num, actor, place) VALUES (?, ?, ?, ?, ?, ?)", at, localDate(at, this.core.meta.settings.timeZone), kind, num, actor, place);
  }

  /** One alarm covers both the daily reset and the earliest claim deadline. */
  async #syncAlarm(): Promise<void> {
    const want = this.core.nextAlarmAt();
    const have = await this.ctx.storage.getAlarm();
    if (want == null) { if (have != null) await this.ctx.storage.deleteAlarm(); }
    else if (have !== want) await this.ctx.storage.setAlarm(want);
  }

  // ---------- live updates ----------
  #isOnline = (id: string): boolean =>
    this.ctx.getWebSockets("t:" + id).some((ws) => ws.readyState === WebSocket.OPEN) ||
    Date.now() - (this.lastSeen.get(id) || 0) < POLL_ONLINE_MS;

  staffState() {
    const { settings, nextResetAt, dayStartedAt, nextNum, joinCode } = this.core.meta;
    return {
      type: "state", tickets: this.core.list(this.#isOnline), settings, nextResetAt, dayStartedAt, joinCode,
      windows: settings.windows, activeWindows: this.core.activeWindows(), windowLimit: this.core.windowLimit(),
      ticketsToday: nextNum - 1, maxTickets: MAX_TICKETS_PER_DAY,
    };
  }

  #send(ws: WebSocket, msg: unknown): void { try { ws.send(JSON.stringify(msg)); } catch {} }
  #broadcastStaff(): void {
    this.#sendStaff();
    this.#broadcastDisplay(); // every change staff see can change what the TV shows
  }
  #sendStaff(): void {
    if (this.#presenceTimer) { clearTimeout(this.#presenceTimer); this.#presenceTimer = null; } // this one covers it
    this.#sendAll(this.ctx.getWebSockets("staff"), () => this.staffState());
  }
  /** Only whether a phone's page is open changed (the TV doesn't show that): soon, together with any others. */
  #presenceChanged(): void {
    this.#presenceTimer ??= setTimeout(() => { this.#presenceTimer = null; this.#sendStaff(); }, PRESENCE_MS);
  }
  /** The same message to several screens, written out once. */
  #sendAll(sockets: WebSocket[], message: () => unknown): void {
    if (!sockets.length) return;
    const text = JSON.stringify(message());
    for (const ws of sockets) try { ws.send(text); } catch {}
  }
  #broadcastDisplay(): void {
    this.#sendAll(this.ctx.getWebSockets("display"), () => this.core.displayView());
  }
  #customerMsg(id: string) { return { type: "status", ...this.core.customerView(id, Date.now()) }; }

  /**
   * Any change can move everyone's place in line or wait estimate, so every connected phone gets its
   * current view. (Outgoing WebSocket messages are free; phones never need to poll while connected.)
   */
  #notifyCustomers(): void {
    const phones: [WebSocket, string][] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const tag = this.ctx.getTags(ws).find((t) => t.startsWith("t:"));
      if (tag) phones.push([ws, tag.slice(2)]);
    }
    // Everyone's place and wait in one pass (see QueueCore.customerViews), not one scan of the line per phone.
    const views = this.core.customerViews(phones.map(([, id]) => id), Date.now());
    for (const [ws, id] of phones) this.#send(ws, { type: "status", ...views.get(id)! });
  }

  /** After claim timers ran out: save, then tell the phones and staff screens. */
  #applyExpiry(expiredIds: string[]): void {
    if (!expiredIds.length) return;
    for (const id of expiredIds) this.#log("noshow", this.core.tickets.get(id)?.num ?? null);
    this.#save();
    this.#notifyCustomers();
    this.#broadcastStaff();
  }

  /** After a reset: tell every waiting phone, then close their connections. */
  #applyReset(clearedIds: string[] | null, actor = ""): void {
    if (!clearedIds) { this.#save(); return; }
    this.#log(actor ? "newday" : "autoreset", null, actor);
    // By date, not by `at`: the index starts with the date, so this doesn't read a year of events every day.
    this.sql.exec("DELETE FROM events WHERE date < ?", new Date(Date.now() - DAYS_KEPT * 86_400_000).toISOString().slice(0, 10));
    this.#save();
    for (const id of clearedIds) {
      for (const ws of this.ctx.getWebSockets("t:" + id)) {
        this.#send(ws, { type: "status", status: "reset" });
        try { ws.close(1000, "reset"); } catch {}
      }
    }
    this.lastSeen.clear();
    this.#broadcastStaff();
  }

  // ---------- push ----------
  async #pushTicket(t: Ticket): Promise<void> {
    const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = this.env;
    let sent = false;
    if (!publicKey || !privateKey || !subject) console.log("push skipped: VAPID keys not set");
    else {
      const vapid: VapidKeys = { publicKey, privateKey, subject };
      const payload = JSON.stringify(pushPayload(t, this.core.meta.base ?? "", this.core.meta.settings.queueName, this.core.meta.settings.language, this.core.placeWords()));
      for (const sub of [...t.subs]) {
        try {
          const r = await sendPush(sub, payload, vapid);
          if (r.ok) sent = true;
          else console.log(`push failed for #${t.num}: ${r.status}`);
          if (r.gone) this.core.dropSub(t.id, sub.endpoint);
        } catch (e) { console.log(`push error for #${t.num}: ${e instanceof Error ? e.message : String(e)}`); }
      }
    }
    // Staff see "Alert sent" or "Alert failed" on this ticket.
    this.core.alertResult(t.id, sent);
    this.#save();
    this.#broadcastStaff();
  }

  // ---------- requests ----------
  async fetch(request: Request): Promise<Response> {
    // /internal/* is called only by the Worker (it never forwards /internal/* from the outside).
    const gate = queueGate({ initialized: this.initialized, deleted: this.deleted }, new URL(request.url).pathname);
    // /healthz: proves a queue object starts and can read its storage. Uses its own object, never a shop's queue.
    if (gate === "health") return new Response(String(this.sql.exec<{ ok: number }>("SELECT 1 AS ok").one().ok));
    if (gate === "gone") return new Response("This queue doesn't exist", { status: 410 });
    if (gate === "init") return request.method === "POST" ? this.#init(request) : new Response("Not found", { status: 404 });
    if (gate === "wipe") return request.method === "POST" ? this.#wipe() : new Response("Not found", { status: 404 });

    // The plan's windows per counter, from the Worker (it alone sets the header). Saved, so the TV, phones and the
    // claim timer use the last one known.
    const limit = parseLimitHeader(request.headers.get(WINDOWS_HEADER));
    // A changed limit changes which windows are active: open staff screens and the TV are told at once.
    if (limit != null && limit !== this.core.windowLimit()) { this.core.setWindowLimit(limit); this.#save(); this.#broadcastStaff(); }
    // The place's customer words, from the Worker too: the lock-screen alert says "It's your turn" outside food places.
    const words = parseWordsHeader(request.headers.get(WORDS_HEADER));
    if (words && words !== this.core.placeWords()) { this.core.setPlaceWords(words); this.#save(); }

    const now = Date.now();
    const cleared = this.core.autoResetIfDue(now);
    const expired = this.core.expireClaims(now);
    if (cleared) this.#applyReset(cleared);
    this.#applyExpiry(expired);
    if (cleared || expired.length) await this.#syncAlarm();

    const url = new URL(request.url);
    const p = url.pathname;
    const post = request.method === "POST";
    const actor = decodeActor(request.headers.get(ACTOR_HEADER));
    let m: RegExpMatchArray | null;
    if (offRefuses(this.off, p, request.headers.get(ADMIN_HEADER) === "1")) {
      return json({ error: "unavailable", message: "This page is unavailable." }, 403);
    }

    if (p === "/ws/staff") return this.#acceptSocket(request, "staff", () => this.staffState());
    if ((m = p.match(/^\/ws\/t\/([a-f0-9]{12})$/))) {
      const id = m[1]!;
      // Only for a ticket that's in the queue. A phone whose ticket is gone falls back to polling,
      // which tells it the ticket was reset or removed.
      if (!this.core.tickets.has(id)) return new Response("No such ticket", { status: 404 });
      // Over the limit: the oldest connections for this ticket make room (their page reconnects if still open).
      const mine = this.ctx.getWebSockets("t:" + id);
      for (const old of mine.slice(0, Math.max(0, mine.length - MAX_SOCKETS_PER_TICKET + 1))) try { old.close(1000, "replaced"); } catch {}
      return this.#acceptSocket(request, "t:" + id, () => this.#customerMsg(id), () => this.#presenceChanged());
    }

    if (p === "/api/state") return json(this.staffState());

    // Aqona turned the shop off (or back on). While off, this queue refuses everyone but Aqona's own people
    // (offRefuses), whichever Worker instance asks; open pages are disconnected, reconnect, and are refused.
    if ((p === "/internal/off" || p === "/internal/on") && post) {
      this.off = p === "/internal/off";
      if (this.off) this.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('off', '1')");
      else this.sql.exec("DELETE FROM meta WHERE k = 'off'");
      if (this.off) for (const ws of this.ctx.getWebSockets()) try { ws.close(1000, "unavailable"); } catch {}
      return json({ ok: true });
    }

    // Activity log for one local date (the Worker checks the owner and the plan), plus the dates that have one.
    if (p === "/internal/log") {
      const date = url.searchParams.get("date") ?? localDate(now, this.core.meta.settings.timeZone);
      const events = this.sql.exec<{ at: number; kind: string; num: number | null; actor: string; place: string }>("SELECT at, kind, num, actor, place FROM events WHERE date = ? ORDER BY at DESC LIMIT 5000", date).toArray() as unknown as LogEvent[];
      const dates = this.sql.exec<{ date: string }>(EVENT_DATES).toArray().map((r) => r.date);
      return json({ events, dates, timeZone: this.core.meta.settings.timeZone });
    }

    // Reports (the Worker checks the owner and the plan): saved days since `from` plus today so far.
    if (p === "/internal/report") {
      const from = url.searchParams.get("from") ?? "0000-00-00";
      const days = this.sql.exec<{ data: string }>("SELECT data FROM days WHERE date >= ? ORDER BY date", from).toArray().map((r) => JSON.parse(r.data) as DaySummary);
      return json({ days, today: this.core.today(now), timeZone: this.core.meta.settings.timeZone });
    }

    // For the join page: queue name, people waiting, and the wait a new customer can expect.
    if (p === "/api/info") return json(this.#queueInfo());
    // The "Now calling" TV: numbers only, live over a socket, with a JSON fallback for polling.
    if (p === "/ws/display") {
      // Full: the screen polls /api/display every 10 s instead.
      if (this.ctx.getWebSockets("display").length >= MAX_DISPLAY_SOCKETS) return new Response("Too many display screens", { status: 429 });
      return this.#acceptSocket(request, "display", () => this.core.displayView());
    }
    if (p === "/api/display") return json(this.core.displayView());

    if (p === "/api/join" && post) {
      const body = await readJson(request);
      if (!body) return json({ error: "bad request" }, 400);
      const r = this.core.join(body, { now, newId });
      if ("error" in r) return r.error === "full" ? json({ error: "full" }, 429) : json({ error: "nearby" }, 403);
      this.#save();
      if (r.created) { this.#log("join", r.ticket.num, "", now, r.ticket.priority ? "Priority" : ""); this.#broadcastStaff(); this.#notifyCustomers(); }
      return json(this.core.publicTicket(r.ticket));
    }

    if ((m = p.match(/^\/api\/ticket\/([a-f0-9]{12})$/))) {
      const id = m[1]!;
      const t = this.core.tickets.get(id);
      return json({ ticket: t ? this.core.publicTicket(t) : null, status: this.core.status(id), view: this.core.customerView(id, now), info: this.#queueInfo() });
    }

    if ((m = p.match(/^\/api\/status\/([a-f0-9]{12})$/))) {
      const id = m[1]!;
      if (this.core.tickets.has(id)) {
        const wasOnline = this.#isOnline(id);
        this.lastSeen.set(id, now);
        if (!wasOnline) this.#presenceChanged();
      }
      return json(this.core.customerView(id, now));
    }

    // A customer switched language on their ticket page (their lock-screen alert follows it).
    if ((m = p.match(/^\/api\/lang\/([a-f0-9]{12})$/)) && post) {
      const body = await readJson(request);
      const ok = this.core.setLang(m[1]!, body?.lang);
      if (ok) this.#save();
      return json({ ok }, ok ? 200 : 400);
    }

    if ((m = p.match(/^\/api\/subscribe\/([a-f0-9]{12})$/)) && post) {
      const sub = await readJson(request);
      const ok = this.core.subscribe(m[1]!, sub);
      if (ok) { this.#save(); this.#broadcastStaff(); }
      // Shows which push services phones use that aren't on the allowed list yet (host only, no address).
      else if (this.core.tickets.has(m[1]!) && typeof sub?.endpoint === "string" && !isPushEndpoint(sub.endpoint)) {
        console.log(`push address refused: ${URL.canParse(sub.endpoint) ? new URL(sub.endpoint).hostname : "not a URL"}`);
      }
      return json({ ok });
    }

    if ((m = p.match(/^\/api\/([a-z]+)\/([a-f0-9]{12})$/)) && post && isAction(m[1]!)) {
      const action = m[1]!;
      const id = m[2]!;
      const body = action === "buzz" ? await readJson(request) : null;
      const r = this.core.act(action, id, now, { window: body?.window });
      if (r.error === "window") return json({ ok: false, error: "window", message: "Pick your window again." }, 409);
      if (r.ok && (r.changed || action === "buzz") && r.ticket) {
        this.#log(ACTIONS_LOGGED[action]!, r.ticket.num, action === "ack" ? "" : actor, now, action === "buzz" ? r.ticket.windowName ?? "" : "");
      }
      if (r.ok) {
        this.#save();
        if (r.changed) this.#notifyCustomers();
        if (r.removed) for (const ws of this.ctx.getWebSockets("t:" + id)) try { ws.close(1000, "removed"); } catch {}
        if (r.changed) this.#broadcastStaff();
        // Push goes out after the state is saved; every Notify (also a repeat) sends it, after any alert still on its way.
        const called = action === "buzz" && r.ticket?.subs.length ? r.ticket : null;
        if (called) this.ctx.waitUntil(this.#alerts(called.id, () => this.#pushTicket(called)));
        await this.#syncAlarm();
      }
      return json({ ok: r.ok, status: this.core.status(id) });
    }

    // Priority lane (staff): take a ticket out of it, or put one in. Places in line change for everyone waiting.
    if ((m = p.match(/^\/api\/priority\/([a-f0-9]{12})$/)) && post) {
      const body = await readJson(request);
      if (typeof body?.on !== "boolean") return json({ error: "bad request" }, 400);
      const t = this.core.tickets.get(m[1]!);
      const changed = this.core.setPriority(m[1]!, body.on);
      if (changed && t) {
        this.#log(body.on ? "priorityon" : "priorityoff", t.num, actor, now);
        this.#save();
        this.#notifyCustomers();
        this.#broadcastStaff();
      }
      return json({ ok: true, changed });
    }

    // Clear waiting (staff): every ticket not called yet goes, as if each were removed.
    if (p === "/api/clear-waiting" && post) {
      const removed = this.core.clearWaiting();
      if (removed.length) {
        for (const t of removed) this.#log("clearwaiting", t.num, actor || "Staff", now);
        this.#save();
        this.#notifyCustomers();
        for (const t of removed) for (const ws of this.ctx.getWebSockets("t:" + t.id)) try { ws.close(1000, "removed"); } catch {}
        this.#broadcastStaff();
        await this.#syncAlarm();
      }
      return json({ ok: true, removed: removed.length });
    }

    if (p === "/api/reset" && post) {
      this.#applyReset(this.core.reset(now), actor || "Staff");
      await this.#syncAlarm();
      return json({ ok: true });
    }

    // Serving windows (owner): the whole list in order. Growing past the plan's limit asks for an upgrade.
    if (p === "/api/windows" && post) {
      const body = await readJson(request);
      if (!body) return json({ error: "bad request" }, 400);
      const r = this.core.setWindows(body.windows, newId);
      if (!r.ok) {
        if (!r.upgrade) return json({ error: r.error }, 400);
        // `next`: the plan with more windows, decided here (the staff screen's own plan may be out of date); null at the most.
        const n = this.core.windowLimit(), next = nextWindowsPlan(n);
        const more = next ? ` More windows come with ${next === "max" ? "Max" : "Pro"}.` : "";
        return json({ error: "upgrade", next, limit: n, message: `Your plan has ${n} window${n === 1 ? "" : "s"} per counter.${more}` }, 402);
      }
      this.#log("settings", null, actor, now);
      this.#save();
      this.#broadcastStaff();
      this.#notifyCustomers();
      return json({ ok: true, windows: this.core.meta.settings.windows });
    }

    if (p === "/api/settings" && post) {
      const body = await readJson(request);
      if (!body) return json({ error: "bad request" }, 400);
      const r = this.core.setSettings(body, now);
      if (!r.ok) return json(r, 400);
      this.#log("settings", null, actor, now);
      this.#save();
      await this.#syncAlarm();
      this.#broadcastStaff();
      return json({ ok: true, settings: this.core.meta.settings, nextResetAt: this.core.meta.nextResetAt });
    }

    return new Response("Not found", { status: 404 });
  }

  #acceptSocket(request: Request, tag: string, firstMessage: () => unknown, onOpen?: () => void): Response {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [tag]);
    this.#send(server, firstMessage());
    if (onOpen) onOpen();
    return new Response(null, { status: 101, webSocket: client });
  }

  async alarm(): Promise<void> {
    if (!this.initialized || this.deleted) { await this.ctx.storage.deleteAlarm(); return; }
    const now = Date.now();
    const cleared = this.core.autoResetIfDue(now);
    if (cleared) this.#applyReset(cleared);
    else { this.core.scheduleNextReset(now); this.#save(); }
    this.#applyExpiry(this.core.expireClaims(now));
    await this.#syncAlarm();
  }

  /** A new queue: remember its address (for push links), the name customers see and any free Wi-Fi from onboarding. */
  async #init(request: Request): Promise<Response> {
    const body = await readJson(request);
    if (!body) return json({ error: "bad request" }, 400);
    if (typeof body.base === "string" && body.base !== this.core.meta.base) { this.core.meta.base = body.base; this.core.touchMeta(); }
    if (typeof body.queueName === "string") {
      const r = this.core.setSettings({ queueName: body.queueName }, Date.now());
      if (!r.ok) return json(r, 400);
    }
    if (body.wifi && typeof body.wifi === "object") {
      const w = body.wifi as Record<string, unknown>;
      const r = this.core.setSettings({ wifiOn: w.wifiOn, wifiSsid: w.wifiSsid, wifiPass: w.wifiPass, wifiOpen: w.wifiOpen, wifiStable: w.wifiStable }, Date.now());
      if (!r.ok) return json(r, 400);
    }
    this.core.touchMeta(); // always save state, so this object counts as set up from now on
    this.#save();
    this.initialized = true;
    await this.#syncAlarm();
    return json({ ok: true });
  }

  /** The queue was deleted: tell connected phones, close every connection, and erase all stored data. */
  async #wipe(): Promise<Response> {
    for (const ws of this.ctx.getWebSockets()) {
      if (this.ctx.getTags(ws).some((t) => t.startsWith("t:"))) this.#send(ws, { type: "status", status: "closed", place: null, waitMin: null, claimLeftMs: null });
      try { ws.close(1000, "deleted"); } catch {}
    }
    this.deleted = true;
    this.core = new QueueCore(); // forget tickets in memory too (names, push addresses)
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    return json({ ok: true });
  }

  #queueInfo() {
    const waiting = this.core.waitingCount();
    return {
      queueName: this.core.meta.settings.queueName, waiting, waitMin: this.core.waitMinutes(waiting + 1), nextNum: this.core.meta.nextNum,
      // Customers only learn that the check is on, never where the shop's saved location is.
      nearbyOnly: this.core.meta.settings.nearbyOnly,
      // The language customers see first; their phone's own choice wins.
      language: this.core.meta.settings.language,
      // Whether the join page offers the priority lane (senior citizen, PWD or pregnant).
      priorityOn: this.core.meta.settings.priorityOn,
    };
  }

  webSocketMessage(): void {} // only "ping", answered by the auto-response

  webSocketClose(ws: WebSocket): void {
    try { ws.close(1000, "closing"); } catch {}
    if (this.ctx.getTags(ws).some((t) => t.startsWith("t:"))) this.#presenceChanged();
  }

  webSocketError(ws: WebSocket): void { this.webSocketClose(ws); }
}
