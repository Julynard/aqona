import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { passedAllowance, allowanceNote, NEAR_ALLOWANCE } from "../src/ticket-allowance.ts";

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

test("the counter page and the dashboard use the same wording and threshold as these rules", () => {
  const staff = readFileSync(import.meta.dirname + "/../src/pages/staff.html", "utf8");
  const app = readFileSync(import.meta.dirname + "/../src/pages/app.html", "utf8");
  assert.ok(staff.includes(`if (!limit || count < limit - ${NEAR_ALLOWANCE}) return null;`), "staff.html threshold");
  assert.ok(staff.includes("'You passed ' + limit + ' tickets today. Pro has no daily limit.'"), "staff.html over text");
  assert.ok(staff.includes("count + ' of ' + limit + ' tickets today.'"), "staff.html near text");
  assert.ok(app.includes("'<div class=\"usagenote\">You passed ' + limit + ' tickets today. Pro has no daily limit. '"), "app.html over text");
  // Same sentences as the rules produce:
  assert.equal(allowanceNote(301, 300)!.text, "You passed 300 tickets today. Pro has no daily limit.");
  assert.equal(allowanceNote(260, 300)!.text, "260 of 300 tickets today.");
});
