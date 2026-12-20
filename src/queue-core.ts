// Queue rules, with no I/O, so they can be unit-tested in plain Node.
// The Durable Object (queue-do.ts) owns one QueueCore, saves what it changed, and tells connected screens.
//
// Concurrency: a Durable Object handles one event at a time, and every method here is synchronous.
// Two customers joining "at the same time" are processed one after the other and get different numbers.

import { isLang, serverText } from "./i18n.ts";
import type { Lang } from "./i18n.ts";
import type { PlaceWords } from "./place-kind.ts";

import { nextResetAfter, isValidResetTime, isValidTimeZone } from "./reset-time.ts";
import { summarizeDay } from "./reports.ts";
import type { DaySummary } from "./reports.ts";

import { activeWindows, cleanWindows } from "./windows.ts";
import type { ServingWindow } from "./windows.ts";

export type TicketStatus = "waiting" | "buzzing" | "coming" | "done" | "noshow";
export type Action = "buzz" | "ack" | "done" | "remove";

export interface PushSubscriptionJSON {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface Ticket {
  id: string;
  num: number;
  name: string;
  status: TicketStatus;
  key: string | null;
  createdAt: number;
  /** First time staff called this ticket (Notify, or Done straight from waiting). Feeds the wait estimate. */
  calledAt: number | null;
  /** Claim deadline while notified / on the way; at this time the ticket becomes No show. */
  claimBy: number | null;
  subs: PushSubscriptionJSON[];
  /** Result of the last Notify's lock-screen alert, for the staff screen. null = no alert was sent. */
  alert: AlertResult;
  /** The customer's chosen language (EN | FIL on their phone); null = the counter's language. */
  lang?: Lang | null;
  /** How many times staff tapped Notify (staff screen only). Missing on tickets saved before it existed. */
  calls?: number;
  /** The serving window that last called this ticket, and its name then (kept if the window is removed). */
  window?: string | null;
  windowName?: string | null;
  /** Priority lane (senior citizen, PWD or pregnant), the customer's own word when they joined. Missing = regular. */
  priority?: boolean;
}

/** "sent" = the push service accepted it (it doesn't prove the phone showed it). */
export type AlertResult = "sending" | "sent" | "failed" | null;

export interface Settings {
  autoReset: boolean;
  resetTime: string; // "HH:MM", 24-hour
  timeZone: string; // IANA name
  queueName: string; // shown to customers, e.g. "Ana's Milk Tea · Counter 1"
  claimMinutes: number; // time to come after Notify before the ticket is a No show
  /** Only people near the shop (or with today's code) may take a number. Needs shopLat/shopLng. */
  nearbyOnly: boolean;
  /** The shop's location, set from a staff phone at the counter. Never shown to customers. */
  shopLat: number | null;
  shopLng: number | null;
  /** Display screen (TV): shown at all, first names next to numbers (off = numbers only), the join QR. */
  displayOn: boolean;
  displayNames: boolean;
  displayQr: boolean;
  /** The shop's promo posters in a column on the TV (only when the shop has some). */
  displayPromos: boolean;
  /**
   * Free Wi-Fi for customers without mobile data: a Wi-Fi QR on the display screen and (if the password
   * never changes) on the printed poster. Anyone who scans it sees the password: meant for a guest network.
   */
  wifiOn: boolean;
  wifiSsid: string;
  wifiPass: string;
  wifiOpen: boolean;
  /** The language customers see first (they can switch on their phone). The TV display follows it. */
  language: Lang;
  /** The password stays the same, so it can go on the printed poster. Off: the display screen only. */
  wifiStable: boolean;
  /** Serving windows, in the owner's order (src/windows.ts). None = one place to go, as before. */
  windows: ServingWindow[];
  /**
   * Priority lane: customers can tick "senior citizen, PWD or pregnant" when they take a number, and go ahead of
   * everyone waiting who didn't. Their own word: nothing else is asked or kept. Staff can take it off a ticket.
   */
  priorityOn: boolean;
}

export interface Meta {
  nextNum: number;
  settings: Settings;
  nextResetAt: number | null;
  dayStartedAt: number | null;
  lastResetIds: string[];
  /** The queue's public address prefix, e.g. "/q/anas-milk-tea" (set by the Worker). "" for the old single queue. */
  base?: string;
  /** Today's 4-digit code: staff tell it to customers who can't share their location. New every day. */
  joinCode?: string;
  /** The plan's windows per counter, last told by the Worker (WINDOWS_HEADER). Missing = 1. */
  windowLimit?: number;
  /** The place's customer words, last told by the Worker (WORDS_HEADER). Missing = "food". */
  words?: PlaceWords;
}

export interface Changes {
  clearAll: boolean;
  put: Ticket[];
  del: string[];
  meta: Meta | null;
  /** Days that just ended, to keep for Reports. */
  days: DaySummary[];
}

export interface ListedTicket {
  id: string;
  num: number;
  name: string;
  status: TicketStatus;
  createdAt: number;
  online: boolean;
  push: boolean;
  alert: AlertResult;
  /** Times notified, so staff can tell a first call from a third. */
  calls: number;
  /** The window it was called to, when the counter has several. */
  windowName: string | null;
  /** In the priority lane. */
  priority: boolean;
}

/** What a "Now calling" TV shows: ticket numbers only, never names. */
export interface DisplayView {
  type: "display";
  /** The counter's language for customers (the TV follows it). */
  language: Lang;
  queueName: string;
  calling: number[];   // notified or on the way, most recently notified first
  preparing: number[]; // waiting, next in line first (priority lane first)
  /** Numbers in "preparing" that are in the priority lane. */
  priority?: number[];
  waitMin: number | null;
  /** The owner turned the screen off: show a plain "turned off" notice instead. */
  off: boolean;
  qr: boolean;
  /** Show the shop's promo posters (the page shows them only when there are some). */
  promos: boolean;
  /** First names by ticket number, only when the owner switched names on (numbers only by default). */
  names?: Record<number, string>;
  /** Free Wi-Fi for customers, when the owner turned it on. */
  wifi?: WifiInfo;
  /** Window names by ticket number for called tickets, when the counter has several windows. */
  windows?: Record<number, string>;
}

export interface WifiInfo { ssid: string; pass: string | null; qr: string }

/** The text of a Wi-Fi QR code (the format phone cameras understand). pass null = open network. */
export function wifiQr(ssid: string, pass: string | null): string {
  const e = (v: string) => v.replace(/([\\;,:"])/g, "\\$1");
  return pass == null ? `WIFI:T:nopass;S:${e(ssid)};;` : `WIFI:T:WPA;S:${e(ssid)};P:${e(pass)};;`;
}

/** The shop's Wi-Fi as shown to customers, or null when it's off. `printed`: only if the password never changes. */
export function wifiInfo(s: Settings, printed = false): WifiInfo | null {
  if (!s.wifiOn || !s.wifiSsid || (printed && !s.wifiStable)) return null;
  const pass = s.wifiOpen ? null : s.wifiPass;
  return { ssid: s.wifiSsid, pass, qr: wifiQr(s.wifiSsid, pass) };
}

/** A customer's first name for the TV: the first word, at most 12 letters. Never the full name. */
export const firstName = (name: string): string => [...(name.trim().split(/\s+/)[0] ?? "")].slice(0, 12).join("");

/** What a customer's phone is told about its ticket (WebSocket and polling use the same shape). */
export interface CustomerView {
  status: TicketStatus | "reset" | "gone";
  place: number | null; // 1 = next in line; only while waiting
  waitMin: number | null; // estimated minutes; null until there is enough history
  claimLeftMs: number | null; // time left to come to the counter after Notify
  windowName: string | null; // where to go, once called, when the counter has several windows
  priority: boolean; // in the priority lane
}

export interface PublicTicket {
  /** The customer's chosen language, so the page opens in the same language as the alert. */
  lang: Lang | null;
  id: string;
  num: number;
  name: string;
  status: TicketStatus;
  createdAt: number;
  priority: boolean;
}

export type JoinResult = { ticket: Ticket; created: boolean } | { error: "full" | "nearby" };
/** error "window": Notify named no window, or one that was removed or paused (the device must pick again). */
export interface ActResult { ok: boolean; changed: boolean; ticket?: Ticket; removed?: boolean; error?: "window" }
export type SettingsResult = { ok: true } | { ok: false; error: string };

export const NAME_MAX = 30;
export const MAX_TICKETS_PER_DAY = 999;
export const QUEUE_NAME_MAX = 60;
export const CLAIM_MINUTES_MAX = 30;

// Push addresses are only accepted from the browsers' own push services, so a made-up address can't
// make the Worker send requests to any other server when staff tap Notify.
//   Chrome, Android, Samsung Internet, Opera: FCM.  Firefox: Mozilla.  Safari (Mac, iPhone): Apple.  Edge: Windows.
const PUSH_HOSTS: readonly RegExp[] = [
  /^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/,
];
const PUSH_ENDPOINT_MAX = 2048;

/** Whether `endpoint` is an https address at a known browser push service (no other port, no user name). */
export function isPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== "string" || endpoint.length > PUSH_ENDPOINT_MAX) return false;
  let u: URL;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== "https:" || u.port !== "" || u.username || u.password) return false;
  return PUSH_HOSTS.some((re) => re.test(u.hostname));
}
export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  autoReset: true, resetTime: "00:00", timeZone: "Asia/Manila", queueName: "", claimMinutes: 5, windows: [],
  nearbyOnly: false, shopLat: null, shopLng: null,
  displayOn: true, displayNames: false, displayQr: true, displayPromos: true,
  wifiOn: false, wifiSsid: "", wifiPass: "", wifiOpen: false, wifiStable: true, language: "en", priorityOn: false,
});

/** Line order: the priority lane first, then by number. */
export const lineOrder = (a: Ticket, b: Ticket): number => Number(!!b.priority) - Number(!!a.priority) || a.num - b.num;
/** "Near the shop": within this many metres of the shop's saved location... */
export const NEARBY_M = 300;
/** ...plus the phone's reported GPS accuracy, up to this much (indoor GPS can be off by hundreds of metres). */
export const ACCURACY_SLACK_MAX_M = 200;
const MIN_MS = 60_000;
// Wait estimate: typical (median) time each of the last few called tickets spent at the front of the line.
const WAIT_SAMPLES = 10;
const WAIT_MIN_SAMPLES = 3;

// Which statuses each action may start from. Anything else is ignored, so a late "On my way"
// tap can't bring back a ticket staff already marked done. A No show can still be notified again
// or marked done (late arrival).
const ALLOWED_FROM: Record<Exclude<Action, "remove">, readonly TicketStatus[]> = {
  buzz: ["waiting", "buzzing", "coming", "noshow"],
  ack: ["buzzing"],
  done: ["waiting", "buzzing", "coming", "noshow"],
};
// The claim timer runs while the customer is notified or on the way.
const CLAIMING: readonly TicketStatus[] = ["buzzing", "coming"];
/** Called tickets that still show where to go (a no-show may still come late). */
const CALLED: readonly TicketStatus[] = [...CLAIMING, "noshow"];
const RESULT: Record<Exclude<Action, "remove">, TicketStatus> = { buzz: "buzzing", ack: "coming", done: "done" };
export const ACTIONS: readonly Action[] = ["buzz", "ack", "done", "remove"];
export const isAction = (s: string): s is Action => (ACTIONS as readonly string[]).includes(s);

const ID_RE = /^[a-f0-9]{12}$/;
const KEY_RE = /^[a-f0-9]{16,64}$/;
export const isTicketId = (s: unknown): s is string => typeof s === "string" && ID_RE.test(s);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** A random 4-digit code, e.g. "0482". */
export function newJoinCode(): string {
  return String(crypto.getRandomValues(new Uint32Array(1))[0]! % 10_000).padStart(4, "0");
}

/** Distance in metres between two points (haversine; plenty accurate at shop scale). */
export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(a)));
}

interface PendingChanges { put: Set<string>; del: Set<string>; clearAll: boolean; meta: boolean; days: DaySummary[] }

/** Lock-screen notification for a notified ticket. `base` is the queue's address prefix. */
export function pushPayload(t: Ticket, base: string, queueName: string, counterLang: Lang = "en", placeWords: PlaceWords = "food"): { title: string; body: string; url: string; tag: string } {
  const no = String(t.num).padStart(3, "0");
  // The customer's own choice, else the counter's language.
  const words = serverText(t.lang ?? counterLang, placeWords);
  return {
    title: words.alertTitle(no),
    body: words.alertBody(t.name, queueName, t.windowName),
    url: `${base}/t/${t.id}`,
    tag: `ticket-${t.id}`,
  };
}

/** Header the Worker sets (and drops when sent from outside) when one of Aqona's own people makes the request. */
export const ADMIN_HEADER = "X-Aqona-Admin";

/**
 * Whether a queue whose shop Aqona turned off refuses this request. The queue keeps its own "off" flag, so a
 * Worker instance whose cached lookup still says "on" (up to 30 s) is refused here too. The Worker's own
 * /internal/* calls and Aqona's own people go through.
 */
export function offRefuses(off: boolean, path: string, admin: boolean): boolean {
  return off && !admin && !path.startsWith("/internal/");
}

/**
 * What a queue's Durable Object may do with a request. An object with no saved state was never set up
 * (or was wiped and then restarted): it serves nothing, so it can't schedule a daily-reset alarm for a
 * queue that no longer exists. A deleted queue is never set up again.
 */
export function queueGate(state: { initialized: boolean; deleted: boolean }, path: string): "serve" | "init" | "wipe" | "gone" | "health" {
  if (path === "/internal/health") return "health";
  if (state.deleted) return "gone";
  if (path === "/internal/init") return "init";
  if (!state.initialized) return "gone";
  if (path === "/internal/wipe") return "wipe";
  return "serve";
}

/** Where a called (notified, on the way or no-show) ticket was told to go; null while waiting or done. */
const calledWindow = (t: Ticket | undefined): string | null =>
  t && CALLED.includes(t.status) ? t.windowName ?? null : null;

export class QueueCore {
  tickets: Map<string, Ticket>;
  meta: Meta;
  changes!: PendingChanges;

  /** `saved` is what was loaded from storage. */
  constructor({ tickets = [], meta = {} }: { tickets?: Ticket[]; meta?: Partial<Meta> } = {}) {
    // Tickets saved before the claim timer existed have no calledAt / claimBy.
    this.tickets = new Map(tickets.map((t) => [t.id, { ...t, calledAt: t.calledAt ?? null, claimBy: t.claimBy ?? null, alert: t.alert ?? null, window: t.window ?? null, windowName: t.windowName ?? null }]));
    this.meta = {
      nextNum: 1,
      settings: { ...DEFAULT_SETTINGS },
      nextResetAt: null,
      dayStartedAt: null,
      lastResetIds: [],
      ...meta,
    };
    this.meta.settings = { ...DEFAULT_SETTINGS, ...this.meta.settings };
    this.#resetChanges();
    // Queues saved before today's code existed get one now (and it is saved with the next change).
    if (!this.meta.joinCode) { this.meta.joinCode = newJoinCode(); this.#touchMeta(); }
  }

  #resetChanges(): void { this.changes = { put: new Set(), del: new Set(), clearAll: false, meta: false, days: [] }; }
  #touch(t: Ticket): void { this.changes.put.add(t.id); }
  #touchMeta(): void { this.changes.meta = true; }
  /** Mark meta as changed after setting a field directly (e.g. `base`). */
  touchMeta(): void { this.#touchMeta(); }

  /** Returns and clears what changed since the last call, for the storage layer to save. */
  takeChanges(): Changes {
    const c = this.changes;
    this.#resetChanges();
    const put: Ticket[] = [];
    for (const id of c.put) {
      const t = this.tickets.get(id);
      if (t) put.push(t);
    }
    return { clearAll: c.clearAll, put, del: [...c.del], meta: c.meta ? this.meta : null, days: c.days };
  }

  /**
   * A customer joins. `key` is a random value the phone sends with its join tap; repeating the same
   * key (double tap, retry after a network error) returns the same ticket instead of a second one.
   */
  join(
    { name, key, lat, lng, acc, code, lang, priority }: { name?: unknown; key?: unknown; lat?: unknown; lng?: unknown; acc?: unknown; code?: unknown; lang?: unknown; priority?: unknown } = {},
    { now, newId }: { now: number; newId: () => string },
  ): JoinResult {
    const cleanKey = typeof key === "string" && KEY_RE.test(key) ? key : null;
    if (cleanKey) {
      // The same tap again (e.g. the reply was lost): the same ticket, in the language chosen since.
      for (const t of this.tickets.values()) if (t.key === cleanKey) { this.setLang(t.id, lang); return { ticket: t, created: false }; }
    }
    if (!this.#mayJoin(lat, lng, acc, code)) return { error: "nearby" };
    if (this.meta.nextNum > MAX_TICKETS_PER_DAY) return { error: "full" };

    let id: string;
    do id = newId(); while (this.tickets.has(id) || !isTicketId(id));

    const t: Ticket = {
      id, num: this.meta.nextNum++, name: String(name ?? "").trim().slice(0, NAME_MAX),
      status: "waiting", key: cleanKey, createdAt: now, calledAt: null, claimBy: null, subs: [], alert: null, lang: isLang(lang) ? lang : null,
    };
    if (priority === true && this.meta.settings.priorityOn) t.priority = true;
    this.tickets.set(id, t);
    if (this.meta.dayStartedAt == null) this.meta.dayStartedAt = now;
    this.#touch(t);
    this.#touchMeta();
    return { ticket: t, created: true };
  }

  /**
   * With "only people at the shop" on: the phone's location must be near the shop, or it must send today's
   * code. The location is the phone's own claim (it can be faked); it stops people joining from a photo of the QR.
   */
  #mayJoin(lat: unknown, lng: unknown, acc: unknown, code: unknown): boolean {
    const { nearbyOnly, shopLat, shopLng } = this.meta.settings;
    if (!nearbyOnly || shopLat == null || shopLng == null) return true;
    if (typeof code === "string" && code.replace(/\s/g, "") === this.meta.joinCode) return true;
    if (!isNum(lat) || !isNum(lng)) return false;
    const slack = isNum(acc) ? Math.min(Math.max(acc, 0), ACCURACY_SLACK_MAX_M) : 0;
    return distanceM(lat, lng, shopLat, shopLng) <= NEARBY_M + slack;
  }

  /** The plan's windows per counter, as last told by the Worker. */
  windowLimit(): number { return this.meta.windowLimit ?? 1; }
  setWindowLimit(n: number): void {
    if (n !== this.windowLimit()) { this.meta.windowLimit = n; this.#touchMeta(); }
  }
  /** "food" or "general" customer words, as the Worker last said (WORDS_HEADER). Picks the alert title. */
  placeWords(): PlaceWords { return this.meta.words ?? "food"; }
  setPlaceWords(w: PlaceWords): void {
    if (w !== this.placeWords()) { this.meta.words = w; this.#touchMeta(); }
  }
  /** Windows staff may call to now (the rest are paused by the plan). */
  activeWindows(): ServingWindow[] { return activeWindows(this.meta.settings.windows, this.windowLimit()); }

  /** The owner's whole list of windows. A rename also renames it on tickets called to that window (no-shows too). */
  setWindows(input: unknown, newId: () => string): { ok: true } | { ok: false; error: string; upgrade?: true } {
    const r = cleanWindows(input, this.meta.settings.windows, this.windowLimit(), newId);
    if (!r.ok) return r;
    this.meta.settings = { ...this.meta.settings, windows: r.windows };
    this.#touchMeta();
    const names = new Map(r.windows.map((w) => [w.id, w.name]));
    for (const t of this.tickets.values()) {
      const name = t.window ? names.get(t.window) : undefined;
      if (name !== undefined && name !== t.windowName && CALLED.includes(t.status)) { t.windowName = name; this.#touch(t); }
    }
    return { ok: true };
  }

  /** Staff or customer action on a ticket. Notify names the device's window when the counter has several. */
  act(action: string, id: string, now: number = Date.now(), opts: { window?: unknown } = {}): ActResult {
    if (!isAction(action)) return { ok: false, changed: false };
    const t = this.tickets.get(id);
    if (!t) return { ok: false, changed: false };
    let win: ServingWindow | null = null;
    if (action === "buzz") {
      const active = this.activeWindows();
      if (active.length > 1) {
        win = active.find((w) => w.id === opts.window) ?? null;
        if (!win) return { ok: false, changed: false, ticket: t, error: "window" };
      }
    }
    if (action === "remove") {
      this.tickets.delete(id);
      this.changes.put.delete(id);
      this.changes.del.add(id);
      return { ok: true, changed: true, removed: true, ticket: t };
    }
    if (!ALLOWED_FROM[action].includes(t.status)) return { ok: false, changed: false, ticket: t };
    let changed = t.status !== RESULT[action];
    t.status = RESULT[action];
    if (action !== "ack" && t.calledAt == null) { t.calledAt = now; changed = true; }
    // Every Notify (including a repeat) restarts the claim timer; Done stops it.
    if (action === "buzz") {
      t.claimBy = now + this.meta.settings.claimMinutes * MIN_MS;
      t.calls = (t.calls ?? 0) + 1;
      t.alert = t.subs.length ? "sending" : null; // the DO sends the push after saving, then calls alertResult
      t.window = win?.id ?? null;
      t.windowName = win?.name ?? null;
      changed = true;
    }
    if (action === "done" && t.claimBy != null) { t.claimBy = null; changed = true; }
    if (changed) this.#touch(t);
    return { ok: true, changed, ticket: t };
  }

  /** Clear waiting: removes every ticket not called yet (oldest first). Called, done and no-show tickets stay. */
  clearWaiting(): Ticket[] {
    const removed = [...this.tickets.values()].filter((t) => t.status === "waiting");
    for (const t of removed) {
      this.tickets.delete(t.id);
      this.changes.put.delete(t.id);
      this.changes.del.add(t.id);
    }
    return removed;
  }

  /**
   * Staff take a ticket out of the priority lane (or put one in, e.g. a senior who didn't tick the box).
   * Only while waiting: once called, its place no longer matters. Returns whether anything changed.
   */
  setPriority(id: string, on: boolean): boolean {
    const t = this.tickets.get(id);
    if (!t || t.status !== "waiting" || !!t.priority === on) return false;
    if (on) t.priority = true; else delete t.priority;
    this.#touch(t);
    return true;
  }

  /** The customer switched language on their ticket page; their alert follows it. */
  setLang(id: string, lang: unknown): boolean {
    const t = this.tickets.get(id);
    if (!t || !isLang(lang)) return false;
    if (t.lang !== lang) { t.lang = lang; this.#touch(t); }
    return true;
  }

  /** Save a phone's push address for a ticket. Replaces an older copy of the same address. */
  subscribe(id: string, sub: unknown): boolean {
    const t = this.tickets.get(id);
    if (!t || !sub || typeof sub !== "object") return false;
    const { endpoint, keys } = sub as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
    if (!isPushEndpoint(endpoint)) return false;
    if (!keys || typeof keys.p256dh !== "string" || typeof keys.auth !== "string") return false;
    const clean: PushSubscriptionJSON = { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
    t.subs = t.subs.filter((s) => s.endpoint !== clean.endpoint).slice(-4); // a phone needs 1; cap junk
    t.subs.push(clean);
    this.#touch(t);
    return true;
  }

  /** Record how the last Notify's lock-screen alert went. No-op if the ticket is gone. */
  alertResult(id: string, sent: boolean): void {
    const t = this.tickets.get(id);
    if (!t) return;
    t.alert = sent ? "sent" : "failed";
    this.#touch(t);
  }

  /** Forget a push address the push service says is dead (HTTP 404/410). */
  dropSub(id: string, endpoint: string): void {
    const t = this.tickets.get(id);
    if (!t) return;
    const before = t.subs.length;
    t.subs = t.subs.filter((s) => s.endpoint !== endpoint);
    if (t.subs.length !== before) this.#touch(t);
  }

  /** Notified / on-the-way tickets whose claim time has run out become No show. Returns their IDs. */
  expireClaims(now: number): string[] {
    const expired: string[] = [];
    for (const t of this.tickets.values()) {
      if (t.claimBy == null || now < t.claimBy || !CLAIMING.includes(t.status)) continue;
      t.status = "noshow";
      t.claimBy = null;
      this.#touch(t);
      expired.push(t.id);
    }
    return expired;
  }

  /** When the Durable Object alarm should next fire: daily reset or first claim deadline, whichever is first. */
  nextAlarmAt(): number | null {
    let next = this.meta.settings.autoReset ? this.meta.nextResetAt : null;
    for (const t of this.tickets.values()) {
      if (t.claimBy != null && CLAIMING.includes(t.status) && (next == null || t.claimBy < next)) next = t.claimBy;
    }
    return next;
  }

  /** How many customers are waiting (not yet called). A new customer would be this + 1. */
  waitingCount(): number {
    let n = 0;
    for (const t of this.tickets.values()) if (t.status === "waiting") n++;
    return n;
  }

  /** Place in line for a waiting ticket (1 = next), or null once it has been called. */
  place(id: string): number | null {
    const me = this.tickets.get(id);
    if (!me || me.status !== "waiting") return null;
    let ahead = 0;
    for (const t of this.tickets.values()) if (t.status === "waiting" && lineOrder(t, me) < 0) ahead++;
    return ahead + 1;
  }

  /**
   * Estimated minutes until a customer at `place` is called, or null without enough history.
   * For each called ticket, its time at the front of the line runs from when the previous ticket was
   * called (or from when it joined, if it joined later), to when it was called. This ignores quiet
   * spells with nobody waiting. The median of the last few is the typical time per ticket.
   */
  waitMinutes(place: number): number | null {
    return this.#waitFor(place, this.#waitMedian());
  }

  /** Median time at the front of the line (ms) over the last called tickets; null until there are enough. */
  #waitMedian(): number | null {
    const called = [...this.tickets.values()].filter((t) => t.calledAt != null).sort((a, b) => a.calledAt! - b.calledAt!);
    const gaps: number[] = [];
    let prev = -Infinity;
    for (const t of called) {
      gaps.push(t.calledAt! - Math.max(t.createdAt, prev));
      prev = t.calledAt!;
    }
    const recent = gaps.slice(-WAIT_SAMPLES).sort((a, b) => a - b);
    if (recent.length < WAIT_MIN_SAMPLES) return null;
    const mid = recent.length >> 1;
    const median = recent.length % 2 ? recent[mid]! : (recent[mid - 1]! + recent[mid]!) / 2;
    return median;
  }

  #waitFor(place: number, median: number | null): number | null {
    return median == null ? null : Math.max(1, Math.round((place * median) / MIN_MS));
  }

  /** Everything a customer's phone shows about its ticket. */
  customerView(id: string, now: number): CustomerView {
    const t = this.tickets.get(id);
    const place = this.place(id);
    return {
      status: this.status(id),
      place,
      waitMin: place == null ? null : this.waitMinutes(place),
      claimLeftMs: t && t.claimBy != null && CLAIMING.includes(t.status) ? Math.max(0, t.claimBy - now) : null,
      windowName: calledWindow(t),
      priority: !!t?.priority,
    };
  }

  /** Every connected phone's view in one go, for a broadcast. Places and the wait estimate are worked out once
   * (a full counter of 999 phones would otherwise scan the whole line once per phone, on every change). */
  customerViews(ids: readonly string[], now: number): Map<string, CustomerView> {
    const places = new Map<string, number>();
    [...this.tickets.values()].filter((t) => t.status === "waiting").sort(lineOrder).forEach((t, i) => places.set(t.id, i + 1));
    const median = this.#waitMedian();
    const out = new Map<string, CustomerView>();
    for (const id of ids) {
      const t = this.tickets.get(id);
      const place = places.get(id) ?? null;
      out.set(id, {
        status: this.status(id),
        place,
        waitMin: place == null ? null : this.#waitFor(place, median),
        claimLeftMs: t && t.claimBy != null && CLAIMING.includes(t.status) ? Math.max(0, t.claimBy - now) : null,
        windowName: calledWindow(t),
        priority: !!t?.priority,
      });
    }
    return out;
  }

  /** What the customer page should show for a ticket ID. */
  status(id: string): TicketStatus | "reset" | "gone" {
    const t = this.tickets.get(id);
    if (t) return t.status;
    return this.meta.lastResetIds.includes(id) ? "reset" : "gone";
  }

  /** Start a new day: every ticket is cleared, numbering restarts at #1, and today's code changes. */
  reset(now: number, joinCode: string = newJoinCode()): string[] {
    // Keep a summary of the day that ends here, for Reports.
    const day = this.today(now);
    if (day.customers) this.changes.days.push(day);
    const cleared = [...this.tickets.keys()];
    this.tickets.clear();
    this.meta.nextNum = 1;
    this.meta.dayStartedAt = now;
    this.meta.lastResetIds = cleared.slice(-MAX_TICKETS_PER_DAY);
    this.meta.joinCode = joinCode;
    this.changes.put.clear();
    this.changes.del.clear();
    this.changes.clearAll = true;
    this.#touchMeta();
    return cleared;
  }

  /** Today's numbers so far (customers, served, no-shows, waits, busy hours), in the shop's time zone. */
  today(now: number): DaySummary {
    return summarizeDay([...this.tickets.values()], this.meta.nextNum - 1, this.meta.dayStartedAt ?? now, this.meta.settings.timeZone);
  }

  /** Validate and apply settings, then work out the next reset time. A refused change applies nothing. */
  setSettings(
    input: { priorityOn?: unknown; autoReset?: unknown; resetTime?: unknown; timeZone?: unknown; queueName?: unknown; claimMinutes?: unknown; nearbyOnly?: unknown; shopLat?: unknown; shopLng?: unknown; displayOn?: unknown; displayNames?: unknown; displayQr?: unknown; displayPromos?: unknown; wifiOn?: unknown; wifiSsid?: unknown; wifiPass?: unknown; wifiOpen?: unknown; wifiStable?: unknown; language?: unknown },
    now: number,
  ): SettingsResult {
    const s: Settings = { ...this.meta.settings };
    if (input.autoReset !== undefined) {
      if (typeof input.autoReset !== "boolean") return { ok: false, error: "autoReset must be true or false" };
      s.autoReset = input.autoReset;
    }
    if (input.resetTime !== undefined) {
      if (!isValidResetTime(input.resetTime)) return { ok: false, error: "resetTime must be HH:MM (24-hour)" };
      s.resetTime = input.resetTime;
    }
    if (input.timeZone !== undefined) {
      if (!isValidTimeZone(input.timeZone)) return { ok: false, error: "Unknown time zone" };
      s.timeZone = input.timeZone;
    }
    if (input.queueName !== undefined) {
      if (typeof input.queueName !== "string") return { ok: false, error: "queueName must be text" };
      s.queueName = input.queueName.trim().slice(0, QUEUE_NAME_MAX);
    }
    if (input.claimMinutes !== undefined) {
      const m = input.claimMinutes;
      if (typeof m !== "number" || !Number.isInteger(m) || m < 1 || m > CLAIM_MINUTES_MAX) {
        return { ok: false, error: `claimMinutes must be a whole number from 1 to ${CLAIM_MINUTES_MAX}` };
      }
      s.claimMinutes = m;
    }
    if (input.shopLat !== undefined || input.shopLng !== undefined) {
      const { shopLat: la, shopLng: ln } = input;
      if (la === null && ln === null) { s.shopLat = null; s.shopLng = null; }
      else if (isNum(la) && isNum(ln) && Math.abs(la) <= 90 && Math.abs(ln) <= 180) { s.shopLat = la; s.shopLng = ln; }
      else return { ok: false, error: "The location must be a latitude and longitude" };
    }
    if (input.nearbyOnly !== undefined) {
      if (typeof input.nearbyOnly !== "boolean") return { ok: false, error: "nearbyOnly must be true or false" };
      s.nearbyOnly = input.nearbyOnly;
    }
    for (const k of ["displayOn", "displayNames", "displayQr", "displayPromos"] as const) {
      if (input[k] === undefined) continue;
      if (typeof input[k] !== "boolean") return { ok: false, error: `${k} must be true or false` };
      s[k] = input[k];
    }
    for (const k of ["wifiOn", "wifiOpen", "wifiStable", "priorityOn"] as const) {
      if (input[k] === undefined) continue;
      if (typeof input[k] !== "boolean") return { ok: false, error: `${k} must be true or false` };
      s[k] = input[k];
    }
    if (input.wifiSsid !== undefined) {
      if (typeof input.wifiSsid !== "string" || input.wifiSsid.trim().length > 32) return { ok: false, error: "The Wi-Fi name can be up to 32 characters" };
      s.wifiSsid = input.wifiSsid.trim();
    }
    if (input.wifiPass !== undefined) {
      if (typeof input.wifiPass !== "string" || input.wifiPass.length > 63) return { ok: false, error: "The Wi-Fi password can be up to 63 characters" };
      s.wifiPass = input.wifiPass;
    }
    if (input.language !== undefined) {
      if (!isLang(input.language)) return { ok: false, error: "Pick English or Taglish" };
      s.language = input.language;
    }
    if (s.wifiOn && !s.wifiSsid) return { ok: false, error: "Enter the Wi-Fi name" };
    if (s.wifiOn && !s.wifiOpen && s.wifiPass.length < 8) return { ok: false, error: "Wi-Fi passwords have at least 8 characters (or tick \"No password\")" };
    if (s.nearbyOnly && (s.shopLat == null || s.shopLng == null)) return { ok: false, error: "Set the shop's location first" };
    this.meta.settings = s;
    this.#touchMeta();
    this.scheduleNextReset(now);
    return { ok: true };
  }

  /** Recalculate nextResetAt from the settings (null when automatic reset is off). */
  scheduleNextReset(now: number): number | null {
    const { autoReset, resetTime, timeZone } = this.meta.settings;
    const next = autoReset ? nextResetAfter(now, resetTime, timeZone) : null;
    if (next !== this.meta.nextResetAt) { this.meta.nextResetAt = next; this.#touchMeta(); }
    return next;
  }

  /**
   * Run the automatic reset if its time has passed. Called on every request and from the alarm,
   * so a missed or late alarm still resets before anyone sees yesterday's queue.
   * Returns the cleared ticket IDs, or null when nothing happened.
   */
  autoResetIfDue(now: number): string[] | null {
    if (this.meta.nextResetAt == null) { if (this.meta.settings.autoReset) this.scheduleNextReset(now); return null; }
    if (!this.meta.settings.autoReset || now < this.meta.nextResetAt) return null;
    const cleared = this.reset(now);
    this.scheduleNextReset(now);
    return cleared;
  }

  /** Tickets newest first, in the shape the staff screen uses. `isOnline(id)` comes from the DO. */
  list(isOnline: (id: string) => boolean = () => false): ListedTicket[] {
    return [...this.tickets.values()].sort((a, b) => b.num - a.num).map((t) => ({
      id: t.id, num: t.num, name: t.name, status: t.status, createdAt: t.createdAt, online: isOnline(t.id), push: t.subs.length > 0, alert: t.alert, calls: t.calls ?? 0, windowName: calledWindow(t), priority: !!t.priority,
    }));
  }

  /** The display screen's view: numbers only, so a TV in a public place never shows names. */
  displayView(): DisplayView {
    const all = [...this.tickets.values()];
    const calledAt = (t: Ticket) => t.claimBy ?? t.calledAt ?? 0; // every Notify restarts claimBy, so a repeat call moves to the front
    const calling = all.filter((t) => t.status === "buzzing" || t.status === "coming").sort((a, b) => calledAt(b) - calledAt(a)).map((t) => t.num);
    const waiting = all.filter((t) => t.status === "waiting").sort(lineOrder);
    const preparing = waiting.map((t) => t.num);
    const set = this.meta.settings;
    if (!set.displayOn) return { type: "display", queueName: set.queueName, calling: [], preparing: [], waitMin: null, off: true, qr: false, promos: false, language: set.language };
    const view: DisplayView = { type: "display", queueName: set.queueName, calling, preparing, waitMin: this.waitMinutes(preparing.length + 1), off: false, qr: set.displayQr, promos: set.displayPromos, language: set.language };
    const wifi = wifiInfo(set);
    if (wifi) view.wifi = wifi;
    const pri = waiting.filter((t) => t.priority).map((t) => t.num);
    if (pri.length) view.priority = pri;
    const windows: Record<number, string> = {};
    for (const t of all) { const w = calledWindow(t); if (w && (t.status === "buzzing" || t.status === "coming")) windows[t.num] = w; }
    if (Object.keys(windows).length) view.windows = windows;
    if (set.displayNames) {
      view.names = {};
      for (const t of all) if (t.name && (t.status === "buzzing" || t.status === "coming" || t.status === "waiting")) view.names[t.num] = firstName(t.name);
    }
    return view;
  }

  publicTicket(t: Ticket): PublicTicket { return { id: t.id, num: t.num, name: t.name, status: t.status, createdAt: t.createdAt, lang: t.lang ?? null, priority: !!t.priority }; }
}

export type WifiSettings = Pick<Settings, "wifiOn" | "wifiSsid" | "wifiPass" | "wifiOpen" | "wifiStable">;

/**
 * Free Wi-Fi typed while setting up a new shop: `{ ssid, pass, open, stable }`, or null/absent for none.
 * Checked by the same rules as Settings, so a bad entry is refused before the shop is created.
 */
export function onboardingWifi(input: unknown): { ok: true; wifi: WifiSettings | null } | { ok: false; error: string } {
  if (input == null) return { ok: true, wifi: null };
  if (typeof input !== "object") return { ok: false, error: "Check the Wi-Fi details" };
  const w = input as Record<string, unknown>;
  const open = w.open === true;
  // An open network has no password to change, so it always goes on the printed poster.
  const core = new QueueCore();
  const r = core.setSettings({ wifiOn: true, wifiSsid: w.ssid, wifiPass: open ? "" : w.pass, wifiOpen: open, wifiStable: open || w.stable !== false }, 0);
  if (!r.ok) return r;
  const { wifiOn, wifiSsid, wifiPass, wifiOpen, wifiStable } = core.meta.settings;
  return { ok: true, wifi: { wifiOn, wifiSsid, wifiPass, wifiOpen, wifiStable } };
}
