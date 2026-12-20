import { test } from "node:test";
import assert from "node:assert/strict";
import { counterName, pickList } from "../src/pick.ts";
import { classifyQueuePath } from "../src/access.ts";
import type { QueueRow } from "../src/queues.ts";

const row = (id: string, name = "Counter " + id): QueueRow => ({ id, workspace_id: "w", slug: "brgy-" + id, name, created_at: 0 });
const info = (queueName: string, waiting = 0, waitMin: number | null = null) => ({ queueName, waiting, waitMin });

test("a counter is called by the part after the place's name", () => {
  assert.equal(counterName(info("Barangay San Jose · Cedula"), row("1")), "Cedula");
  assert.equal(counterName(info("City Hall · Permits · Window A"), row("1")), "Permits · Window A");
});

test("without a place part, the whole customer name; without one, the dashboard name", () => {
  assert.equal(counterName(info("Clearance"), row("1")), "Clearance");
  assert.equal(counterName(info(""), row("1", "Business Permit")), "Business Permit");
});

test("the list keeps the owner's order, links each counter's own take-a-number page and marks paused ones", () => {
  const list = pickList([row("1"), row("2"), row("3")], [info("Brgy · Cedula", 4, 12), info("Brgy · Clearance"), info("Brgy · Permit", 1)], new Set(["3"]));
  assert.deepEqual(list, [
    { href: "/q/brgy-1", name: "Cedula", waiting: 4, waitMin: 12, paused: false },
    { href: "/q/brgy-2", name: "Clearance", waiting: 0, waitMin: null, paused: false },
    { href: "/q/brgy-3", name: "Permit", waiting: 1, waitMin: null, paused: true },
  ]);
});

test("a counter whose queue didn't answer is left out", () => {
  assert.deepEqual(pickList([row("1"), row("2")], [null, info("Brgy · Clearance")], new Set()).map((c) => c.name), ["Clearance"]);
});

test("the pick page is public (GET only)", () => {
  assert.equal(classifyQueuePath("/pick", "GET")?.need, "public");
  assert.equal(classifyQueuePath("/pick", "POST"), null);
});
