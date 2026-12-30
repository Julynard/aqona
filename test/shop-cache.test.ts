import { test } from "node:test";
import assert from "node:assert/strict";
import { BriefCache } from "../src/shop-cache.ts";

function counted<T>(...answers: (T | Error)[]) {
  let calls = 0;
  const load = async (): Promise<T> => { const a = answers[Math.min(calls++, answers.length - 1)]!; if (a instanceof Error) throw a; return a; };
  return { load, calls: () => calls };
}

test("a value is read once, then again after its time is up", async () => {
  const c = new BriefCache<string>(30, 1000), db = counted("old", "new");
  assert.equal(await c.get("ws", db.load, 0), "old");
  assert.equal(await c.get("ws", db.load, 29), "old");
  assert.equal(db.calls(), 1);
  assert.equal(await c.get("ws", db.load, 30), "new");
});

test("shops never see each other's values", async () => {
  const c = new BriefCache<string>();
  assert.equal(await c.get("a", async () => "A", 0), "A");
  assert.equal(await c.get("b", async () => "B", 0), "B");
});

test("a write clears it, and a read already on its way can't bring the old value back", async () => {
  const c = new BriefCache<string>(30, 1000);
  let answer!: (v: string) => void;
  const slow = c.get("ws", () => new Promise<string>((r) => { answer = r; }), 0);
  c.clear();
  answer("old");
  assert.equal(await slow, "old");
  assert.equal(await c.get("ws", async () => "new", 1), "new");
});

test("when the database fails, the last value is used for a while, then the error shows", async () => {
  const c = new BriefCache<string>(30, 1000), db = counted<string>("last", new Error("overloaded"));
  await c.get("ws", db.load, 0);
  const log = console.error; console.error = () => {};
  try { assert.equal(await c.get("ws", db.load, 500), "last"); } finally { console.error = log; }
  await assert.rejects(c.get("ws", db.load, 1000), /overloaded/);
  await assert.rejects(new BriefCache<string>().get("ws", async () => { throw new Error("no last value"); }), /no last value/);
});

test("it can't grow without end: the oldest entry makes room", async () => {
  const c = new BriefCache<number>(30, 1000, 2);
  for (let i = 0; i < 5; i++) await c.get("ws" + i, async () => i, 0);
  assert.equal(c.size, 2);
});
