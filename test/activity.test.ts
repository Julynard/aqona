import { test } from "node:test";
import assert from "node:assert/strict";
import { toRows, toCsv, decodeActor, EVENT_TEXT } from "../src/activity.ts";

const AT = Date.UTC(2026, 10, 22, 2, 5, 0); // 10:05 Manila

test("rows are newest first, say what happened, and fill in who", () => {
  const rows = toRows([
    { at: AT, kind: "join", num: 7, actor: "", counter: "Counter 1" },
    { at: AT + 60_000, kind: "notify", num: 7, actor: "Marco", counter: "Counter 1" },
    { at: AT + 120_000, kind: "noshow", num: 7, actor: "", counter: "Counter 1" },
    { at: AT + 30_000, kind: "done", num: 3, actor: "", counter: "Drive-thru" },
  ]);
  assert.deepEqual(rows.map((r) => r.what), [EVENT_TEXT.noshow.what, "Notified", "Marked done", "Took a number"]);
  assert.deepEqual(rows.map((r) => r.who), ["Automatic", "Marco", "Staff", "Customer"]);
});

test("CSV has a header, local times and padded ticket numbers", () => {
  const csv = toCsv(toRows([{ at: AT, kind: "done", num: 7, actor: "Ana Reyes", counter: "Counter 1" }]), "Asia/Manila");
  const [head, line] = csv.trim().split("\r\n");
  assert.equal(head, "Time,Counter,Ticket,What,Who");
  assert.equal(line, '"2026-11-22 10:05:00","Counter 1","007","Marked done","Ana Reyes"');
});

test("CSV cells can't become spreadsheet formulas, and quotes are escaped", () => {
  const csv = toCsv(toRows([{ at: AT, kind: "done", num: null, actor: '=HYPERLINK("x")', counter: 'A "B"' }]), "Asia/Manila");
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(csv.includes('"A ""B"""'));
});

test("the actor header is decoded safely", () => {
  assert.equal(decodeActor(encodeURIComponent("José · Staff")), "José · Staff");
  assert.equal(decodeActor("%E0%A4%A"), "");
  assert.equal(decodeActor(null), "");
  assert.equal(decodeActor("x".repeat(200)).length, 80);
});

test("Clear waiting is logged per ticket", () => {
  assert.equal(EVENT_TEXT.clearwaiting.what, "Removed (Clear waiting)");
  assert.equal(toRows([{ at: AT, kind: "clearwaiting", num: 12, actor: "Marco", counter: "Counter 1" }])[0]!.who, "Marco");
});

test("Notify rows say which window called the number", () => {
  const rows = toRows([
    { at: AT, kind: "notify", num: 7, actor: "Marco", counter: "Counter 1", place: "Room 3" },
    { at: AT + 1, kind: "notify", num: 8, actor: "Marco", counter: "Counter 1", place: "" },
    { at: AT + 2, kind: "notify", num: 9, actor: "Marco", counter: "Counter 1" },
  ]);
  assert.deepEqual(rows.map((r) => r.what), ["Notified", "Notified", "Notified · Room 3"]);
});
