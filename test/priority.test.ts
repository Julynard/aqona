import { test } from "node:test";
import assert from "node:assert/strict";
import { QueueCore } from "../src/queue-core.ts";
import { classifyQueuePath } from "../src/access.ts";

let counter = 0;
const newId = () => (++counter).toString(16).padStart(12, "0");
const NOW = Date.UTC(2026, 11, 20, 2, 0);
function join(q: QueueCore, priority?: unknown) {
  const r = q.join({ priority }, { now: NOW, newId });
  if ("error" in r) throw new Error(r.error);
  return r.ticket;
}
const lane = () => { const q = new QueueCore(); assert.deepEqual(q.setSettings({ priorityOn: true }, NOW), { ok: true }); return q; };

test("the priority lane is off by default, and a ticked box is then ignored", () => {
  const q = new QueueCore();
  assert.equal(q.meta.settings.priorityOn, false);
  const t = join(q, true);
  assert.equal(t.priority, undefined);
  assert.equal(q.publicTicket(t).priority, false);
});

test("with the lane on, a priority customer goes ahead of everyone waiting who isn't", () => {
  const q = lane();
  const a = join(q), b = join(q), c = join(q, true);
  assert.equal(q.place(c.id), 1);
  assert.equal(q.place(a.id), 2);
  assert.equal(q.place(b.id), 3);
  assert.deepEqual(q.displayView().preparing, [3, 1, 2]);
  assert.deepEqual(q.displayView().priority, [3]);
});

test("priority customers keep their own order among themselves", () => {
  const q = lane();
  join(q); const p1 = join(q, true); const p2 = join(q, true);
  assert.equal(q.place(p1.id), 1);
  assert.equal(q.place(p2.id), 2);
});

test("only a real true counts as priority", () => {
  const q = lane();
  for (const v of ["true", 1, "yes", {}]) assert.equal(join(q, v).priority, undefined);
});

test("the batch views give the same places as place()", () => {
  const q = lane();
  const ts = [join(q), join(q, true), join(q), join(q, true)];
  const views = q.customerViews(ts.map((t) => t.id), NOW);
  for (const t of ts) assert.equal(views.get(t.id)!.place, q.place(t.id));
  assert.equal(views.get(ts[1]!.id)!.priority, true);
  assert.equal(views.get(ts[0]!.id)!.priority, false);
});

test("staff can take priority off (back in number order) or put it on, only while waiting", () => {
  const q = lane();
  const a = join(q), p = join(q, true);
  assert.equal(q.setPriority(p.id, false), true);
  assert.equal(q.place(p.id), 2);
  assert.equal(q.setPriority(p.id, false), false); // nothing to change
  assert.equal(q.setPriority(a.id, true), true);
  assert.equal(q.place(a.id), 1);
  q.act("buzz", a.id, NOW);
  assert.equal(q.setPriority(a.id, false), false); // called already
  assert.equal(q.setPriority("ffffffffffff", true), false);
  assert.equal(q.list().find((t) => t.id === a.id)!.priority, true);
});

test("a calling ticket isn't in the line, whatever its lane", () => {
  const q = lane();
  const p = join(q, true), b = join(q);
  q.act("buzz", p.id, NOW);
  assert.equal(q.place(p.id), null);
  assert.equal(q.place(b.id), 1);
  assert.equal(q.displayView().priority, undefined);
});

test("priorityOn must be true or false", () => {
  const q = new QueueCore();
  assert.equal(q.setSettings({ priorityOn: "yes" }, NOW).ok, false);
});

test("only signed-in staff may change a ticket's lane", () => {
  assert.equal(classifyQueuePath("/api/priority/0123456789ab", "POST")?.need, "staff");
});
