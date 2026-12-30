// Food parks (backlog C2) against a real SQLite database made from migrations/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { PARK_MAX_STALLS, addStall, createPark, listedIn, parkByToken, parkList, parkOf, parkPage, parkSlugTaken, pausedStalls, removeStall, renewParkLink, setStallOrder, stallOrderProblem, stallsOf } from "../src/park.ts";
import { forgetShops } from "../src/shop-cache.ts";

const NOW = Date.UTC(2026, 11, 30, 4), DAY = 86_400_000;
function database() {
  const sql = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").filter((x) => x.endsWith(".sql")).sort()) sql.exec(readFileSync("migrations/" + f, "utf8"));
  let queries = 0;
  const statement = (text: string, args: unknown[] = []) => {
    const run = async <T>(f: (s: ReturnType<DatabaseSync["prepare"]>, a: never[]) => T) => { queries++; return f(sql.prepare(text), args as never[]); };
    return {
      bind: (...a: unknown[]) => statement(text, a),
      run: () => run((s, a) => ({ meta: { changes: Number(s.run(...a).changes) } })),
      all: () => run((s, a) => ({ results: s.all(...a) })),
      first: () => run((s, a) => s.get(...a) ?? null),
    };
  };
  const db = { prepare: (t: string) => statement(t), batch: async (l: { run: () => unknown }[]) => { const out = []; for (const s of l) out.push(await s.run()); return out; } } as unknown as D1Database;
  const shop = (id: string, counters = 1) => {
    sql.prepare('insert into "organization" (id, name, slug, "createdAt") values (?, ?, ?, ?)').run(id, "Shop " + id, "ws-" + id, "2026-01-01");
    for (let i = 1; i <= counters; i++) sql.prepare("insert into queue (id, workspace_id, slug, name, created_at) values (?, ?, ?, ?, ?)").run(`${id}-${i}`, id, `${id}-${i}`, `Stall ${id} ${i}`, i);
  };
  const plan = (ws: string, name: string, ends: number) => sql.prepare('insert into "plan_period" (id, workspace_id, plan, cycle, starts_at, ends_at, amount_php, method, recorded_by, created_at) values (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)').run(ws + name, ws, name, "month", ends - 30 * DAY, ends, "comp", "test", ends - 30 * DAY);
  return { sql, db, shop, plan, queries: () => queries };
}
async function withPark() {
  const d = database();
  d.shop("owner", 2);
  assert.ok(await createPark(d.db, { workspaceId: "owner", slug: "riverside", name: "Riverside", language: "en" }, NOW));
  return { ...d, park: (await parkOf(d.db, "owner"))! };
}
const env = (db: D1Database, answer: (id: string) => Response | Error) => ({ DB: db, QUEUE: { idFromName: (id: string) => id, get: (id: string) => ({ fetch: async () => { const r = answer(id); if (r instanceof Error) throw r; return r; } }) } }) as unknown as Env;
const info = (queueName: string, waiting = 0) => Response.json({ queueName, waiting, waitMin: null });

test("a shop has one park, and a new invite link stops the old one", async () => {
  const { db, park } = await withPark();
  assert.equal(await createPark(db, { workspaceId: "owner", slug: "second", name: "Second", language: "en" }, NOW), false);
  const token = await renewParkLink(db, park.id);
  assert.equal(await parkByToken(db, park.token), null);
  assert.equal((await parkByToken(db, token))?.id, park.id);
});

test("a counter is in one park at a time; it can leave and join again", async () => {
  const { db, shop, park } = await withPark();
  shop("other"); await createPark(db, { workspaceId: "other", slug: "other", name: "Other", language: "en" }, NOW);
  const second = (await parkOf(db, "other"))!;
  assert.equal(await addStall(db, park.id, "owner-1", NOW), "ok");
  assert.equal(await addStall(db, second.id, "owner-1", NOW), "listed");
  assert.deepEqual([...await listedIn(db, "owner")], [["owner-1", "Riverside"]]);
  assert.equal(await removeStall(db, "owner-1", second.id), false, "another park can't take it off this one");
  assert.equal(await removeStall(db, "owner-1"), true);
  assert.equal(await addStall(db, second.id, "owner-1", NOW), "ok");
});

test("a park stops at its limit", async () => {
  const { db, shop, park } = await withPark();
  shop("big", PARK_MAX_STALLS + 1);
  const r = [];
  for (let i = 1; i <= PARK_MAX_STALLS + 1; i++) r.push(await addStall(db, park.id, "big-" + i, NOW));
  assert.deepEqual([r.filter((x) => x === "ok").length, r.at(-1)], [PARK_MAX_STALLS, "full"]);
});

test("a new order must name every stall once", async () => {
  const { db, park } = await withPark();
  await addStall(db, park.id, "owner-1", NOW); await addStall(db, park.id, "owner-2", NOW);
  await setStallOrder(db, park.id, ["owner-2", "owner-1"]);
  assert.deepEqual((await stallsOf(db, park.id)).map((s) => s.queueId), ["owner-2", "owner-1"]);
  assert.equal(stallOrderProblem(["a", "b"], ["b", "a"]), null);
  for (const bad of [["a"], ["a", "a"], ["a", "c"], "ab", null]) assert.ok(stallOrderProblem(bad, ["a", "b"]));
});

test("when the park's shop is deleted its address stays taken, and its stalls can join another park", async () => {
  const { sql, db, shop, park } = await withPark();
  shop("stall"); await addStall(db, park.id, "stall-1", NOW);
  sql.exec(`delete from "organization" where id = 'owner'`);
  assert.equal(await parkSlugTaken(db, "riverside"), true);
  assert.equal(await parkByToken(db, park.token), null);
  assert.equal((await listedIn(db, "stall")).size, 0);
  shop("next"); await createPark(db, { workspaceId: "next", slug: "next", name: "Next", language: "en" }, NOW);
  assert.equal(await addStall(db, (await parkOf(db, "next"))!.id, "stall-1", NOW), "ok");
  sql.exec(`delete from queue where id = 'stall-1'`);
  assert.equal((await stallsOf(db, (await parkOf(db, "next"))!.id)).length, 0);
});

test("a stall over its own shop's plan is paused; a paid one isn't", async () => {
  const { db, shop, plan, park } = await withPark();
  shop("free", 2); shop("paid", 2); plan("paid", "pro", NOW + DAY);
  for (const id of ["free-1", "free-2", "paid-2"]) await addStall(db, park.id, id, NOW);
  assert.deepEqual([...await pausedStalls(db, park.id, NOW)], ["free-2"]);
});

test("the list: a stall that didn't answer stays without a count; a deleted one goes", () => {
  const row = (id: string) => ({ queueId: id, slug: id, counter: "Counter " + id, shop: "Shop", workspaceId: "ws" });
  assert.deepEqual(parkList([row("a"), row("b"), row("c")], [{ queueName: "Ana's", waiting: 3, waitMin: 6 }, null, "gone"], new Set(["a"])), [
    { href: "/q/a", name: "Ana's", waiting: 3, waitMin: 6, paused: true },
    { href: "/q/b", name: "Counter b", waiting: null, waitMin: null, paused: false },
  ]);
});

test("the page: closed without Max, open with it (grace too), and gone when the shop is turned off", async () => {
  const { sql, db, plan, park } = await withPark();
  await addStall(db, park.id, "owner-1", NOW);
  const e = env(db, () => info("Ana's", 2));
  const at = async (now: number) => { forgetShops(); return parkPage(e, "riverside", now); };
  assert.equal(await parkPage(e, "nowhere", NOW), null);
  assert.deepEqual([(await at(NOW))?.state, (await at(NOW))?.stalls.length], ["closed", 0]);
  plan("owner", "max", NOW);
  assert.deepEqual((await at(NOW - DAY))?.stalls.map((s) => s.name), ["Ana's"]);
  assert.equal((await at(NOW + 3 * DAY))?.state, "open");
  assert.equal((await at(NOW + 10 * DAY))?.state, "closed");
  sql.exec(`insert into "shop_block" values ('owner', 'test', 'admin', 1)`);
  assert.equal((await at(NOW - DAY))?.state, "off");
});

test("30 stalls: few database queries, and each queue is asked once in 30 seconds", async () => {
  const d = await withPark();
  d.plan("owner", "max", NOW + DAY);
  for (let i = 0; i < PARK_MAX_STALLS; i++) { d.shop("s" + i); await addStall(d.db, d.park.id, `s${i}-1`, NOW); }
  forgetShops();
  let asked = 0;
  const e = env(d.db, () => { asked++; return info("Stall"); });
  const before = d.queries();
  await parkPage(e, "riverside", NOW); await parkPage(e, "riverside", NOW + 20_000);
  assert.equal(asked, PARK_MAX_STALLS);
  assert.ok(d.queries() - before <= 10, `${d.queries() - before} queries`);
});
