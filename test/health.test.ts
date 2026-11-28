import { test } from "node:test";
import assert from "node:assert/strict";
import { checkHealth, healthResponse, HEALTH_OBJECT } from "../src/health.ts";
import type { HealthDeps } from "../src/health.ts";

const goodDb: HealthDeps["db"] = { prepare: () => ({ first: async <T>() => ({ ok: 1 }) as T }) };
const badDb: HealthDeps["db"] = { prepare: () => ({ first: async () => { throw new Error("D1 down"); } }) };

function queue(answer: () => Promise<Response>, seen: { name?: string; url?: string } = {}): HealthDeps["queue"] {
  return {
    idFromName: (name) => { seen.name = name; return name as unknown as DurableObjectId; },
    get: () => ({ fetch: async (url) => { seen.url = url; return answer(); } }),
  };
}
const goodQueue = () => queue(async () => new Response("1"));

test("healthy when the database and a queue object both answer", async () => {
  const seen: { name?: string; url?: string } = {};
  const h = await checkHealth({ db: goodDb, queue: queue(async () => new Response("1"), seen) });
  assert.deepEqual(h, { ok: true, db: true, queue: true });
  assert.equal(seen.name, HEALTH_OBJECT, "uses its own object, never a shop's queue");
  assert.equal(new URL(seen.url!).pathname, "/internal/health");
  const r = healthResponse(h);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Cache-Control"), "no-store");
});

test("database down -> 503 and says which part failed", async () => {
  const h = await checkHealth({ db: badDb, queue: goodQueue() });
  assert.deepEqual(h, { ok: false, db: false, queue: true });
  assert.equal(healthResponse(h).status, 503);
});

test("queue object down, erroring or answering wrong -> 503", async () => {
  for (const answer of [
    async () => { throw new Error("DO down"); },
    async () => new Response("1", { status: 500 }),
    async () => new Response("This queue doesn't exist", { status: 410 }),
  ]) {
    const h = await checkHealth({ db: goodDb, queue: queue(answer) });
    assert.deepEqual(h, { ok: false, db: true, queue: false });
    assert.equal(healthResponse(h).status, 503);
  }
});
