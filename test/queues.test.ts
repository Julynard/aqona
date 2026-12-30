import { test } from "node:test";
import assert from "node:assert/strict";
import { makeQueue } from "../src/queues.ts";

// A stand-in for D1 that records each statement it runs.
function fakeDb() {
  const ran: { sql: string; args: unknown[] }[] = [];
  const db = {
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => ({ run: async () => { ran.push({ sql, args }); return { success: true }; } }),
    }),
  } as unknown as D1Database;
  return { db, ran };
}

const made = (ran: { sql: string }[]) => ran.some((r) => /^insert into queue/i.test(r.sql));
const removed = (ran: { sql: string; args: unknown[] }[], id: string) => ran.some((r) => /^delete from queue/i.test(r.sql) && r.args.includes(id));
const usedUp = (ran: { sql: string }[]) => ran.some((r) => /deleted_slug/i.test(r.sql));

test("a counter whose queue is set up is kept", async () => {
  const { db, ran } = fakeDb();
  const row = await makeQueue(db, "ws1", "Ana's", "anas", async () => new Response("{}", { status: 200 }));
  assert.ok(row && row !== "full");
  assert.equal(row.slug, "anas");
  assert.ok(made(ran));
  assert.ok(!removed(ran, row.id));
});

test("a counter whose queue setup is refused is removed again", async () => {
  for (const status of [400, 500, 503]) {
    const { db, ran } = fakeDb();
    let id = "";
    const row = await makeQueue(db, "ws1", "Ana's", "anas", async (r) => { id = r.id; return new Response("{}", { status }); });
    assert.equal(row, null, `status ${status}`);
    assert.ok(removed(ran, id), `status ${status}`);
  }
});

test("a counter whose queue setup call fails is removed again", async () => {
  const { db, ran } = fakeDb();
  let id = "";
  const row = await makeQueue(db, "ws1", "Ana's", "anas", async (r) => { id = r.id; throw new Error("network lost"); });
  assert.equal(row, null);
  assert.ok(removed(ran, id));
});

test("a failed setup doesn't use up the address", async () => {
  const { db, ran } = fakeDb();
  await makeQueue(db, "ws1", "Ana's", "anas", async () => new Response("{}", { status: 500 }));
  assert.ok(!usedUp(ran));
});
