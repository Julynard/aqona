import { test } from "node:test";
import assert from "node:assert/strict";
import { activeWindows, cleanWindows, nextWindowsPlan, parseLimitHeader, WINDOW_NAME_MAX } from "../src/windows.ts";
import { limitsFor } from "../src/plans.ts";

const W = (id: string, name: string) => ({ id, name });
let n = 0;
const newId = () => "n" + ++n;

test("activeWindows keeps the first ones up to the limit", () => {
  const all = [W("a", "A"), W("b", "B"), W("c", "C")];
  assert.deepEqual(activeWindows(all, 1), [W("a", "A")]);
  assert.deepEqual(activeWindows(all, 5), all);
  assert.deepEqual(activeWindows(all, 0), [W("a", "A")]);
  assert.deepEqual(activeWindows([], 5), []);
});

test("cleanWindows keeps known ids and gives new ones", () => {
  n = 0;
  const r = cleanWindows([{ id: "a", name: " Room 1 " }, { name: "Room 2" }, { id: "zzz", name: "Room 3" }], [W("a", "Window 1")], 5, newId);
  assert.deepEqual(r, { ok: true, windows: [W("a", "Room 1"), W("n1", "Room 2"), W("n2", "Room 3")] });
});

test("cleanWindows allows an empty list (back to one place to go)", () => {
  assert.deepEqual(cleanWindows([], [W("a", "A")], 5, newId), { ok: true, windows: [] });
});

test("cleanWindows refuses empty, long and repeated names", () => {
  assert.equal(cleanWindows([{ name: "  " }], [], 5, newId).ok, false);
  assert.equal(cleanWindows([{ name: "x".repeat(WINDOW_NAME_MAX + 1) }], [], 5, newId).ok, false);
  assert.equal(cleanWindows([{ name: "x".repeat(WINDOW_NAME_MAX) }], [], 5, newId).ok, true);
  assert.equal(cleanWindows([{ name: "Room 1" }, { name: "room 1" }], [], 5, newId).ok, false);
  assert.equal(cleanWindows([{ name: 5 }], [], 5, newId).ok, false);
});

test("cleanWindows refuses growing past the plan limit", () => {
  const r = cleanWindows([{ id: "a", name: "A" }, { name: "B" }], [W("a", "A")], 1, newId);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.upgrade, true);
});

test("a Max counter with all 10 windows is told it has the most, not to upgrade", () => {
  const ten = Array.from({ length: 10 }, (_, i) => W("w" + i, "W" + i));
  const r = cleanWindows([...ten, { name: "One more" }], ten, 10, newId);
  assert.equal(!r.ok && r.upgrade, true);
  assert.equal(nextWindowsPlan(10), null);
});

test("nextWindowsPlan names the plan that gives more windows", () => {
  assert.equal(nextWindowsPlan(limitsFor("free").windows), "pro");
  assert.equal(nextWindowsPlan(limitsFor("pro").windows), "max");
  assert.equal(nextWindowsPlan(limitsFor("max").windows), null);
});

test("after a downgrade the owner can still rename, reorder and remove", () => {
  const prev = [W("a", "A"), W("b", "B"), W("c", "C")];
  assert.equal(cleanWindows([{ id: "c", name: "C2" }, { id: "a", name: "A" }, { id: "b", name: "B" }], prev, 1, newId).ok, true);
  assert.equal(cleanWindows([{ id: "a", name: "A" }, { id: "b", name: "B" }], prev, 1, newId).ok, true);
});

test("cleanWindows refuses more than 10 and non-arrays", () => {
  const eleven = Array.from({ length: 11 }, (_, i) => ({ name: "W" + i }));
  assert.equal(cleanWindows(eleven, [], 100, newId).ok, false);
  assert.equal(cleanWindows("A,B", [], 5, newId).ok, false);
  assert.equal(cleanWindows(null, [], 5, newId).ok, false);
});

test("parseLimitHeader reads a whole number from 1 to 100", () => {
  assert.equal(parseLimitHeader("5"), 5);
  assert.equal(parseLimitHeader("100"), 100);
  for (const v of ["0", "abc", null, "101", "2.5", ""]) assert.equal(parseLimitHeader(v), null, String(v));
});

test("plans: Free 1 window per counter, Pro 5, Max 10", () => {
  assert.equal(limitsFor("free").windows, 1);
  assert.equal(limitsFor("pro").windows, 5);
  assert.equal(limitsFor("max").windows, 10);
});
