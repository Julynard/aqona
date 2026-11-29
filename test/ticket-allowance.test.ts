import { test } from "node:test";
import assert from "node:assert/strict";
import { passedAllowance, allowanceNote } from "../src/ticket-allowance.ts";

test("a Free counter passes its 300 a day once: on ticket 301", () => {
  assert.equal(passedAllowance(301, 300), true);
  for (const n of [1, 299, 300, 302, 999]) assert.equal(passedAllowance(n, 300), false, String(n));
  assert.equal(passedAllowance(301, null), false); // paid plans have no daily allowance
});

test("near and past the allowance, staff and owner are told; customers keep getting numbers", () => {
  assert.equal(allowanceNote(249, 300), null);
  assert.deepEqual(allowanceNote(250, 300), { over: false, text: "250 of 300 tickets today." });
  assert.deepEqual(allowanceNote(300, 300), { over: false, text: "300 of 300 tickets today." });
  assert.deepEqual(allowanceNote(301, 300), { over: true, text: "You passed 300 tickets today. Pro has no daily limit." });
  assert.equal(allowanceNote(500, null), null);
});
