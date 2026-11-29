import { test } from "node:test";
import assert from "node:assert/strict";
import { monthStart, signupsByDay, isMoneyReceived } from "../src/admin-api.ts";
import { PAYMONGO_TEST_NOTE } from "../src/billing/providers.ts";

test("month start is Manila midnight on the 1st", () => {
  assert.equal(monthStart(Date.parse("2026-11-28T10:00:00Z")), Date.parse("2026-10-31T16:00:00Z"));
  // 01:00 on Dec 1 in Manila is still Nov 30 in UTC.
  assert.equal(monthStart(Date.parse("2026-11-30T17:00:00Z")), Date.parse("2026-11-30T16:00:00Z"));
  assert.equal(monthStart(Date.parse("2027-01-01T00:00:00Z")), Date.parse("2026-12-31T16:00:00Z"));
});

test("sign-ups are grouped by Manila date and zero-filled", () => {
  const at = ["2026-11-27T17:00:00Z", "2026-11-28T01:00:00Z", "2026-11-26T03:00:00Z", "2026-11-01T03:00:00Z", "not a date"];
  assert.deepEqual(signupsByDay(at, Date.parse("2026-11-28T10:00:00Z"), 3), [
    { date: "2026-11-26", count: 1 }, { date: "2026-11-27", count: 0 }, { date: "2026-11-28", count: 2 },
  ]);
  assert.equal(signupsByDay([], Date.parse("2026-11-28T10:00:00Z")).length, 30);
});

test("only real payments count as money received", () => {
  const p = { voidedAt: null, amountPhp: 299, method: "paymongo", note: null } as const;
  assert.equal(isMoneyReceived(p), true);
  assert.equal(isMoneyReceived({ ...p, method: "manual" }), true);
  assert.equal(isMoneyReceived({ ...p, note: PAYMONGO_TEST_NOTE }), false);
  assert.equal(isMoneyReceived({ ...p, method: "simulated" }), false);
  assert.equal(isMoneyReceived({ ...p, method: "comp", amountPhp: 0 }), false);
  assert.equal(isMoneyReceived({ ...p, voidedAt: 1 }), false);
});
