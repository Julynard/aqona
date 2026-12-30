// Two calls at the same moment (a double tap, two tabs, two payments) against a real SQLite database made from migrations/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { addMember, createInvite, invitesOf, membersOf } from "../src/team.ts";
import { makeQueue, queuesOf } from "../src/queues.ts";
import { insertPeriod, periodsOf } from "../src/periods.ts";
import type { NewPeriod } from "../src/periods.ts";
import { applyBillingEvent } from "../src/billing/events.ts";

const NOW = Date.UTC(2026, 11, 23, 4);
const DAY = 86_400_000;

/** D1's calls over node:sqlite. Every call waits a turn first, so calls started together really interleave. */
function database() {
  const sql = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").filter((x) => x.endsWith(".sql")).sort()) sql.exec(readFileSync("migrations/" + f, "utf8"));
  const turn = () => new Promise<void>((r) => setImmediate(r));
  const statement = (text: string, args: unknown[] = []) => {
    // D1 lets ?1 be used several times with values bound by position; node:sqlite does the same.
    const run = <T>(f: (s: ReturnType<DatabaseSync["prepare"]>, a: never[]) => T) => turn().then(() => f(sql.prepare(text), args as never[]));
    return {
      bind: (...a: unknown[]) => statement(text, a),
      run: () => run((s, a) => ({ success: true, meta: { changes: Number(s.run(...a).changes) } })),
      all: () => run((s, a) => ({ results: s.all(...a) })),
      first: () => run((s, a) => s.get(...a) ?? null),
    };
  };
  sql.exec(`insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ('owner', 'Ana', 'ana@example.com', 1, '2026-01-01', '2026-01-01'), ('staff', 'Ben', 'ben@example.com', 1, '2026-01-01', '2026-01-01');
    insert into "organization" (id, name, slug, "createdAt") values ('ws', 'Shop', 'ws-1', '2026-01-01');
    insert into "member" (id, "organizationId", "userId", role, "createdAt") values ('m1', 'ws', 'owner', 'owner', '2026-01-01');`);
  return { sql, db: { prepare: (t: string) => statement(t) } as unknown as D1Database };
}

test("accepting an invite twice at once adds the person once", async () => {
  const { db } = database();
  await Promise.all([addMember(db, "ws", "staff", NOW), addMember(db, "ws", "staff", NOW)]);
  assert.deepEqual((await membersOf(db, "ws")).map((m) => m.userId), ["owner", "staff"]);
});

test("two invites at once can't take the same last seat", async () => {
  const { db } = database();
  const made = await Promise.all([createInvite(db, "ws", "a@example.com", "owner", NOW, 2), createInvite(db, "ws", "b@example.com", "owner", NOW, 2)]);
  assert.equal(made.filter(Boolean).length, 1);
  assert.equal((await invitesOf(db, "ws", NOW)).length, 1);
});

test("the same person invited twice at once gets one invite; an expired one doesn't block a new one", async () => {
  const { db } = database();
  const made = await Promise.all([createInvite(db, "ws", "a@example.com", "owner", NOW, null), createInvite(db, "ws", "a@example.com", "owner", NOW, null)]);
  assert.equal(made.filter(Boolean).length, 1);
  assert.ok(await createInvite(db, "ws", "a@example.com", "owner", NOW + 8 * DAY, null));
});

test("two counters added at once can't pass the plan's limit", async () => {
  const { db } = database();
  const add = (slug: string) => makeQueue(db, "ws", slug, slug, async () => new Response("{}"), NOW, 1);
  const made = await Promise.all([add("one"), add("two")]);
  assert.equal(made.filter((q) => q === "full").length, 1);
  assert.equal((await queuesOf(db, "ws")).length, 1);
});

const period = (reference: string): NewPeriod => ({ workspaceId: "ws", plan: "pro", cycle: "month", startsAt: NOW, endsAt: NOW + 30 * DAY, amountPhp: 299, method: "simulated", reference, note: null, recordedBy: "test" });

test("a period worked out from out-of-date periods isn't saved", async () => {
  const { db, sql } = database();
  const seen = await periodsOf(db, "ws");
  assert.ok("id" in await insertPeriod(db, period("p1"), NOW, seen));
  assert.deepEqual(await insertPeriod(db, period("p2"), NOW, seen), { error: "changed" });
  const now = await periodsOf(db, "ws");
  assert.deepEqual(await insertPeriod(db, period("p1"), NOW, now), { error: "duplicate" });
  sql.exec("update plan_period set voided_at = 1");
  assert.deepEqual(await insertPeriod(db, period("p3"), NOW, now), { error: "changed" });
});

function subscribed() {
  const d = database();
  d.sql.exec(`insert into billing_subscription (id, workspace_id, provider, provider_ref, plan, cycle, status, cancel_at_period_end, starts_at, created_by, created_at, updated_at)
    values ('s1', 'ws', 'simulated', 'ref1', 'pro', 'month', 'active', 0, ${NOW}, 'owner', ${NOW}, ${NOW})`);
  const pay = (id: string) => applyBillingEvent({ DB: d.db } as unknown as Env, "simulated", { id: "ev-" + id, type: "payment.paid", subRef: "ref1", paymentId: id, amountPhp: 299, paidAt: NOW }, NOW);
  return { ...d, pay };
}

test("two different payments at once: the second's paid time follows the first's", async () => {
  const { db, pay } = subscribed();
  assert.deepEqual(await Promise.all([pay("a"), pay("b")]), ["applied", "applied"]);
  const [later, first] = await periodsOf(db, "ws");
  assert.equal(later!.startsAt, first!.endsAt);
});

test("the same payment twice at once is recorded once", async () => {
  const { db, pay } = subscribed();
  const done = await Promise.all([pay("a"), pay("a")]);
  assert.deepEqual(done.sort(), ["applied", "duplicate"]);
  assert.equal((await periodsOf(db, "ws")).length, 1);
});

test("a person can't own two places: the place's slug is unique", () => {
  const { sql } = database();
  const add = (id: string) => sql.exec(`insert into "organization" (id, name, slug, "createdAt") values ('${id}', 'X', 'ws-u-owner', '2026-01-01')`);
  add("x1");
  assert.throws(() => add("x2"), /UNIQUE/);
});
