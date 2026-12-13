// The admin screen's API (/api/admin/*), for Aqona's own people (SUPERADMIN_EMAILS) only. Everyone else,
// signed out included, gets the same 404 as any unknown address (src/index.ts checks before calling this).
// Shops and their plan state, payments, sign-ups; record an outside payment, give free time, void a record.

import type { SessionInfo } from "./auth.ts";
import { isSuperadmin } from "./access.ts";
import { PRICES, limitsFor } from "./plans.ts";
import { BILLING_TZ, GRACE_MS, compPeriod, manilaDay, nextPeriod, planState } from "./plan-state.ts";
import { passedDays } from "./ticket-allowance.ts";
import type { Cycle, PaidPlan } from "./plan-state.ts";
import { allPeriods, cleanText, insertPeriod, periodProblem, periodsOf, voidPeriod } from "./periods.ts";
import type { NewPeriod, PeriodRow } from "./periods.ts";
import { zonedParts, zonedTimeToUtc } from "./reset-time.ts";
import { endSimulatedTime, subscriptionById, subscriptionsOf } from "./billing/store.ts";
import { applyBillingEvent } from "./billing/events.ts";
import { simulated } from "./billing/simulated.ts";
import { PAYMONGO_TEST_NOTE } from "./billing/providers.ts";
import { currentSubscription, renewalOf } from "./billing/rules.ts";
import { blockHistory, blockReasonProblem, markHandled, reportsList, setShopOff, shopsOff } from "./moderation.ts";
import { forgetSlug, queuesOf } from "./queues.ts";
import { KIND_LABELS, KIND_SQL, parseKind } from "./place-kind.ts";
import { MENU_LIST, PROMO_LIST, listPhotos, removePhoto } from "./photo-list.ts";
import type { Photo, PhotoListSpec } from "./photo-list.ts";

const DAY_MS = 86_400_000;
const json = (obj: unknown, status = 200): Response => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const notFound = (): Response => new Response("Not found", { status: 404 });

/** Money received: test payments (simulated, or PayMongo with a test key) and free time never count. */
export function isMoneyReceived(x: Pick<PeriodRow, "voidedAt" | "amountPhp" | "method" | "note">): boolean {
  return x.voidedAt === null && x.amountPhp > 0 && x.method !== "simulated" && x.note !== PAYMONGO_TEST_NOTE;
}

/** First moment of the current month in Asia/Manila. */
export function monthStart(now: number): number {
  const p = zonedParts(now, BILLING_TZ);
  return zonedTimeToUtc(p.year, p.month, 1, 0, 0, BILLING_TZ);
}

const manilaDate = manilaDay;

/** New shops per Asia/Manila day for the last `days` days (oldest first, days with none included). */
export function signupsByDay(createdAtIso: readonly string[], now: number, days = 30): { date: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const iso of createdAtIso) {
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) counts.set(manilaDate(ms), (counts.get(manilaDate(ms)) ?? 0) + 1);
  }
  const out: { date: string; count: number }[] = [];
  for (let i = days - 1; i >= 0; i--) { const date = manilaDate(now - i * DAY_MS); out.push({ date, count: counts.get(date) ?? 0 }); }
  return out;
}

interface ShopRow { id: string; name: string; createdAt: string; ownerEmail: string | null; counters: number; people: number; kind: string | null }

const SHOPS_SQL = `select o.id, o.name, o."createdAt" as createdAt, u.email as ownerEmail, ${KIND_SQL} as kind,
  (select count(*) from queue q where q.workspace_id = o.id) as counters,
  (select count(*) from "member" m2 where m2."organizationId" = o.id) as people
  from "organization" o left join "member" m on m."organizationId" = o.id and m.role = 'owner' left join "user" u on u.id = m."userId"`;

async function shopRows(db: D1Database, id?: string): Promise<ShopRow[]> {
  const r = id ? await db.prepare(SHOPS_SQL + " where o.id = ?").bind(id).all<ShopRow>() : await db.prepare(SHOPS_SQL + ' order by o."createdAt" desc').all<ShopRow>();
  return r.results;
}

const byShop = (periods: PeriodRow[]): Map<string, PeriodRow[]> => {
  const m = new Map<string, PeriodRow[]>();
  for (const p of periods) { const list = m.get(p.workspaceId) ?? []; list.push(p); m.set(p.workspaceId, list); }
  return m;
};

function shopView(s: ShopRow, periods: PeriodRow[], now: number) {
  const state = planState(periods, now);
  // kind: what kind of place (D9); none stored = an older shop.
  const kind = parseKind(s.kind) ?? "shop";
  return { ...s, kind, kindLabel: KIND_LABELS[kind], state, paused: Math.max(0, s.counters - limitsFor(state.plan).queues) };
}

// Backlog D5/D7: an admin removes one menu photo or promo without turning the whole shop off.
// The address names the list; the table comes only from this fixed map, never from input.
export const ADMIN_PHOTO_LISTS: Readonly<Record<"menu" | "promo", PhotoListSpec>> = Object.freeze({ menu: MENU_LIST, promo: PROMO_LIST });
export const ADMIN_PHOTO_REMOVE = /^\/api\/admin\/shops\/([^/]{1,80})\/(menu|promo)\/([a-f0-9]{12})\/remove$/;
/** What the admin page shows for each photo: the full picture and the small one (the menu has no small copy). */
export const adminPhotoView = (photos: readonly Photo[]): { id: string; url: string; thumbUrl: string }[] =>
  photos.map((x) => ({ id: x.id, url: "/" + x.key, thumbUrl: "/" + (x.thumbKey ?? x.key) }));

const num = (v: unknown): number => (typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN);

export async function handleAdmin(request: Request, env: Env, session: SessionInfo | null): Promise<Response> {
  if (!session || !isSuperadmin(session.user.email, env.SUPERADMIN_EMAILS)) return notFound();
  const url = new URL(request.url);
  const p = url.pathname;
  const now = Date.now();
  let m: RegExpMatchArray | null;

  if (p === "/api/admin/shops" && request.method === "GET") {
    const [shops, periods, off, busy] = await Promise.all([shopRows(env.DB), allPeriods(env.DB), shopsOff(env.DB), passedDays(env.DB, manilaDay(now - 29 * DAY_MS))]);
    const per = byShop(periods);
    // busy: days in the last 30 (today and the 29 before) a Free counter passed 300 tickets (shops outgrowing Free).
    return json({ shops: shops.map((s) => ({ ...shopView(s, per.get(s.id) ?? [], now), off: off.has(s.id), busy: busy.get(s.id) ?? null })) });
  }

  if ((m = p.match(/^\/api\/admin\/shops\/([^/]{1,80})$/)) && request.method === "GET") {
    const [shop] = await shopRows(env.DB, m[1]!);
    if (!shop) return json({ error: "No such shop." }, 404);
    const [periods, subscriptions, off, history, busy, menu, promos] = await Promise.all([periodsOf(env.DB, shop.id), subscriptionsOf(env.DB, shop.id), shopsOff(env.DB, [shop.id]), blockHistory(env.DB, shop.id), passedDays(env.DB, manilaDay(now - 29 * DAY_MS), shop.id),
      listPhotos(env.DB, MENU_LIST, shop.id), listPhotos(env.DB, PROMO_LIST, shop.id)]);
    const view = shopView(shop, periods, now);
    return json({
      shop: { ...view, off: off.has(shop.id), busy: busy.get(shop.id) ?? null }, periods, subscriptions, blockHistory: history,
      // Promos past promoLimit are kept but paused (customers don't see them).
      menu: adminPhotoView(menu), promos: adminPhotoView(promos), promoLimit: limitsFor(view.state.plan).promos,
      // Turning a shop off doesn't touch billing: the admin sees when it still renews by itself.
      autoRenew: renewalOf(currentSubscription(subscriptions, now)).autoRenew,
      next: { month: nextPeriod(periods, "month", now), year: nextPeriod(periods, "year", now) }, prices: PRICES,
    });
  }

  if (p === "/api/admin/overview" && request.method === "GET") {
    const [shops, periods] = await Promise.all([shopRows(env.DB), allPeriods(env.DB)]);
    const names = new Map(shops.map((s) => [s.id, s.name]));
    const from = monthStart(now);
    const real = isMoneyReceived;
    const month = periods.filter((x) => real(x) && x.createdAt >= from);
    // Paying shops: on a paid plan now (or in grace) thanks to money, not free time.
    let payingShops = 0;
    for (const [id, list] of byShop(periods)) {
      if (!names.has(id)) continue; // a deleted shop's payments are kept for the books, but it isn't paying
      if (planState(list, now).status === "free") continue;
      if (list.some((x) => real(x) && x.startsAt <= now && now < x.endsAt + GRACE_MS)) payingShops++;
    }
    return json({
      payments: periods.slice(0, 200).map((x) => ({ ...x, shop: names.get(x.workspaceId) ?? "(deleted shop)" })),
      monthTotal: month.reduce((a, x) => a + x.amountPhp, 0), monthCount: month.length, payingShops,
      signups: signupsByDay(shops.map((s) => s.createdAt), now),
    });
  }

  // Reports from customers: open (newest first) or handled.
  if (p === "/api/admin/reports" && request.method === "GET") {
    return json({ reports: await reportsList(env.DB, url.searchParams.get("state") === "handled" ? "handled" : "open") });
  }

  if (request.method !== "POST") return json({ error: "not found" }, 404);
  let body: Record<string, unknown> = {};
  try { const v: unknown = JSON.parse((await request.text()).slice(0, 10_000) || "{}"); if (v && typeof v === "object" && !Array.isArray(v)) body = v as Record<string, unknown>; else throw 0; }
  catch { return json({ error: "bad request" }, 400); }
  const by = session.user.email;

  if ((m = p.match(/^\/api\/admin\/reports\/([0-9a-f-]{36})\/handled$/))) {
    return (await markHandled(env.DB, m[1]!, by, now)) ? json({ ok: true }) : json({ error: "No such open report." }, 404);
  }

  // Remove one menu photo or promo. The files go first, so even if the rest fails the picture is already gone
  // for everyone (its address is public). No history table yet: who removed what, and why, goes to the Worker logs.
  if ((m = p.match(ADMIN_PHOTO_REMOVE))) {
    const [, workspaceId, kind, id] = m as unknown as [string, string, "menu" | "promo", string];
    const problem = blockReasonProblem(body.reason);
    if (problem) return json({ error: problem }, 400);
    const spec = ADMIN_PHOTO_LISTS[kind];
    const photo = (await listPhotos(env.DB, spec, workspaceId)).find((x) => x.id === id);
    if (!photo) return json({ error: "That photo isn't on this shop." }, 404);
    await env.LOGOS.delete(photo.thumbKey ? [photo.key, photo.thumbKey] : [photo.key]);
    await removePhoto(env.DB, spec, workspaceId, id);
    const reason = (body.reason as string).trim();
    console.log("admin: removed a " + kind + " photo", JSON.stringify({ workspaceId, id, by, reason }));
    return json({ ok: true });
  }

  // Turn a shop off or back on. Nothing is deleted; billing isn't touched.
  if ((m = p.match(/^\/api\/admin\/shops\/([^/]{1,80})\/(block|unblock)$/))) {
    const [shop] = await shopRows(env.DB, m[1]!);
    if (!shop) return json({ error: "No such shop." }, 404);
    const off = m[2] === "block";
    const problem = off ? blockReasonProblem(body.reason) : null;
    if (problem) return json({ error: problem }, 400);
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 200) : "";
    const changed = await setShopOff(env.DB, shop.id, off, by, reason, now);
    // Each queue keeps its own copy of the switch, so every Worker instance is refused at once (their cached
    // lookups catch up within 30 s); turning off also disconnects the pages open now. Done even when the
    // switch was already in that state, so trying again repairs a queue that was missed.
    let missed = 0;
    for (const q of await queuesOf(env.DB, shop.id)) {
      forgetSlug(q.slug);
      try {
        const r = await env.QUEUE.get(env.QUEUE.idFromName(q.id)).fetch(new Request("https://queue/internal/" + (off ? "off" : "on"), { method: "POST" }));
        if (!r.ok && r.status !== 410) missed++;
      } catch (e) { missed++; console.error("admin: couldn't reach a queue", q.id, e instanceof Error ? e.message : e); }
    }
    if (missed) return json({ error: `${missed} counter${missed === 1 ? "" : "s"} couldn't be reached. Try again.` }, 502);
    if (!changed) return json({ error: off ? "This shop is already off." : "This shop is already on." }, 409);
    return json({ ok: true });
  }

  if (p === "/api/admin/periods") {
    const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId : "";
    if (!workspaceId || !(await shopRows(env.DB, workspaceId)).length) return json({ error: "No such shop." }, 404);
    const plan = body.plan as PaidPlan;
    const note = cleanText(body.note, 500);
    let rec: NewPeriod;
    if (body.kind === "comp") {
      const days = num(body.days);
      if (!Number.isInteger(days) || days < 1 || days > 366) return json({ error: "Enter 1 to 366 days." }, 400);
      const dates = compPeriod(await periodsOf(env.DB, workspaceId), days, now);
      rec = { workspaceId, plan, cycle: "custom", ...dates, amountPhp: 0, method: "comp", reference: null, note, recordedBy: by };
    } else if (body.kind === "manual") {
      rec = {
        workspaceId, plan, cycle: body.cycle as Cycle, startsAt: num(body.startsAt), endsAt: num(body.endsAt), amountPhp: num(body.amountPhp),
        method: "manual", reference: cleanText(body.reference, 100), note, recordedBy: by,
      };
    } else return json({ error: "Pick a payment or free time." }, 400);
    const problem = periodProblem(rec);
    if (problem) return json({ error: problem }, 400);
    const r = await insertPeriod(env.DB, rec, now);
    if ("error" in r) return json({ error: "That reference is already recorded." }, 409);
    return json({ id: r.id });
  }

  // Time machine for test subscriptions: a renewal paid or failed now, the subscription ending now, or skipping grace.
  if (p === "/api/admin/simulate") {
    const sub = await subscriptionById(env.DB, typeof body.subscriptionId === "string" ? body.subscriptionId : "");
    if (!sub) return json({ error: "No such subscription." }, 404);
    const action = body.action;
    if (action !== "renew-paid" && action !== "renew-failed" && action !== "end" && action !== "skip-grace") return json({ error: "Unknown action." }, 400);
    if (sub.provider !== "simulated") return json({ error: "Only test subscriptions can be time-travelled." }, 409);
    if (action === "renew-paid") await applyBillingEvent(env, "simulated", simulated.paidEvent(sub, now), now);
    if (action === "renew-failed" || action === "end") {
      await applyBillingEvent(env, "simulated", simulated.event(action === "end" ? "subscription.ended" : "payment.failed", sub), now);
      await endSimulatedTime(env.DB, sub.workspaceId, now);
    }
    if (action === "skip-grace") await endSimulatedTime(env.DB, sub.workspaceId, now - GRACE_MS - 1);
    return json({ ok: true, state: planState(await periodsOf(env.DB, sub.workspaceId), now) });
  }

  if ((m = p.match(/^\/api\/admin\/periods\/([0-9a-f-]{1,40})\/void$/))) {
    const r = await voidPeriod(env.DB, m[1]!, by, now);
    if (r === "missing") return json({ error: "No such record." }, 404);
    if (r === "already") return json({ error: "Already voided." }, 409);
    return json({ ok: true });
  }

  return json({ error: "not found" }, 404);
}
