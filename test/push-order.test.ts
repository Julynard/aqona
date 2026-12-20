import { test } from "node:test";
import assert from "node:assert/strict";
import { latestInOrder } from "../src/push-order.ts";

// A job that finishes only when told to, so the test decides the order network calls would end in.
function gate() {
  let open!: () => void;
  const done = new Promise<void>((r) => { open = r; });
  return { done, open };
}

test("jobs for one ticket run one at a time, in call order", async () => {
  const run = latestInOrder();
  const log: string[] = [];
  const slow = gate();
  const first = run("t1", async () => { log.push("first start"); await slow.done; log.push("first end"); });
  const second = run("t1", async () => { log.push("second start"); });
  await Promise.resolve();
  assert.deepEqual(log, ["first start"]); // the second waits even though it would finish sooner
  slow.open();
  await Promise.all([first, second]);
  assert.deepEqual(log, ["first start", "first end", "second start"]);
});

test("a job replaced by a newer one before it started is skipped", async () => {
  const run = latestInOrder();
  const log: string[] = [];
  const slow = gate();
  const a = run("t1", async () => { log.push("a"); await slow.done; });
  const b = run("t1", async () => { log.push("b"); });
  const c = run("t1", async () => { log.push("c"); });
  slow.open();
  await Promise.all([a, b, c]);
  assert.deepEqual(log, ["a", "c"]); // b was out of date before it began
});

test("different tickets don't wait for each other", async () => {
  const run = latestInOrder();
  const log: string[] = [];
  const slow = gate();
  const a = run("t1", async () => { await slow.done; log.push("t1"); });
  await run("t2", async () => { log.push("t2"); });
  assert.deepEqual(log, ["t2"]);
  slow.open();
  await a;
  assert.deepEqual(log, ["t2", "t1"]);
});

test("a failed job doesn't stop the next one", async () => {
  const run = latestInOrder();
  const log: string[] = [];
  const a = run("t1", async () => { throw new Error("network lost"); });
  const b = run("t1", async () => { log.push("b"); });
  await assert.rejects(a);
  await b;
  assert.deepEqual(log, ["b"]);
});
