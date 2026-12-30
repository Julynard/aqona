// Lookups that must stay quick with many shops and a year of tickets: each uses an index instead of reading the whole table.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { EVENT_DATES } from "../src/activity.ts";
import { deleteExpiredSignIns } from "../src/auth.ts";

const plan = (db: DatabaseSync, sql: string): string => (db.prepare("explain query plan " + sql).all() as { detail: string }[]).map((r) => r.detail).join("; ");
function accounts(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").filter((x) => x.endsWith(".sql")).sort()) db.exec(readFileSync("migrations/" + f, "utf8"));
  return db;
}
function events(rows: [number, string][]): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  // The same table and index as src/queue-do.ts.
  db.exec("CREATE TABLE events (at INTEGER NOT NULL, date TEXT NOT NULL, kind TEXT NOT NULL, num INTEGER, actor TEXT NOT NULL DEFAULT ''); CREATE INDEX events_date ON events (date, at)");
  for (const [at, date] of rows) db.prepare("insert into events (at, date, kind) values (?, ?, 'join')").run(at, date);
  return db;
}

test("the activity log's dates: each once, newest first, at most 90, none on an empty log", () => {
  const dates = (db: DatabaseSync) => (db.prepare(EVENT_DATES).all() as { date: string }[]).map((r) => r.date);
  assert.deepEqual(dates(events([])), []);
  assert.deepEqual(dates(events([[1, "2026-12-01"], [2, "2026-12-01"], [3, "2026-12-05"], [4, "2026-12-03"]])), ["2026-12-05", "2026-12-03", "2026-12-01"]);
  const many = Array.from({ length: 120 }, (_, i): [number, string] => [i, new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10)]);
  const got = dates(events(many));
  assert.equal(got.length, 90);
  assert.equal(got[0], many[119]![1]);
});

test("the activity log never reads the whole year for its dates or its daily clean-up", () => {
  const db = events([]);
  assert.doesNotMatch(plan(db, EVENT_DATES), /SCAN events/);
  const purge = readFileSync("src/queue-do.ts", "utf8").match(/DELETE FROM events WHERE [^"]+/)![0].replace("?", "'2026-01-01'");
  assert.match(plan(db, purge), /SEARCH events USING .*INDEX events_date/);
});

test("the hourly checks and deletes use an index", () => {
  const db = accounts();
  for (const [index, sql] of [
    ["plan_period_subscription_idx", "select max(ends_at) from plan_period where subscription_id = 'a' and voided_at is null"],
    ["billing_subscription_status_idx", "select * from billing_subscription where provider = 'paymongo' and status in ('active', 'past_due')"],
    ["home_counter_queue_idx", "select 1 from home_counter where queue_id = 'a'"],
    ["invitation_inviterId_idx", `select 1 from invitation where "inviterId" = 'a'`],
    ["session_expiresAt_idx", `delete from session where "expiresAt" < 'a'`],
    ["verification_expiresAt_idx", `delete from verification where "expiresAt" < 'a'`],
  ] as const) assert.ok(plan(db, sql).includes(index), `${index}: ${plan(db, sql)}`);
});

test("expired sessions and codes are deleted; the ones still good stay", async () => {
  const sql = accounts(), now = Date.UTC(2026, 11, 30, 4);
  const iso = (ms: number) => new Date(ms).toISOString();
  sql.exec(`insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ('u', 'Ana', 'a@example.com', 1, '2026-01-01', '2026-01-01')`);
  for (const [id, at] of [["old", now - 1], ["good", now + 60_000]] as const) {
    sql.prepare(`insert into session (id, "expiresAt", token, "createdAt", "updatedAt", "userId") values (?, ?, ?, 'x', 'x', 'u')`).run(id, iso(at), id);
    sql.prepare(`insert into verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt") values (?, 'x', 'x', ?, 'x', 'x')`).run(id, iso(at));
  }
  const db = {
    prepare: (t: string) => ({ bind: (...a: never[]) => () => ({ meta: { changes: Number(sql.prepare(t).run(...a).changes) } }) }),
    batch: async (s: (() => unknown)[]) => s.map((f) => f()),
  } as unknown as D1Database;
  assert.equal(await deleteExpiredSignIns(db, now), 2);
  for (const t of ["session", "verification"]) assert.deepEqual(sql.prepare(`select id from ${t}`).all().map((r) => r.id), ["good"], t);
});
