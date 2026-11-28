import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanText, periodProblem } from "../src/periods.ts";
import type { NewPeriod } from "../src/periods.ts";

const DAY = 86_400_000;
const good: NewPeriod = {
  workspaceId: "ws1", plan: "pro", cycle: "month", startsAt: Date.parse("2026-11-28T00:00:00Z"), endsAt: Date.parse("2026-12-28T00:00:00Z"),
  amountPhp: 299, method: "manual", reference: null, note: null, recordedBy: "admin@example.com",
};

test("blank reference and note become null", () => {
  assert.equal(cleanText("  ", 100), null);
  assert.equal(cleanText("", 100), null);
  assert.equal(cleanText(" ab ", 100), "ab");
  assert.equal(cleanText("x".repeat(150), 100)!.length, 100);
  assert.equal(cleanText(5, 100), null);
  assert.equal(cleanText(null, 100), null);
});

test("a good manual payment passes", () => {
  assert.equal(periodProblem(good), null);
  assert.equal(periodProblem({ ...good, method: "comp", cycle: "custom", amountPhp: 0 }), null);
});

test("bad periods are refused", () => {
  assert.equal(periodProblem({ ...good, plan: "free" as never }), "Pick Pro or Max.");
  assert.equal(periodProblem({ ...good, cycle: "week" as never }), "Pick monthly, yearly or custom.");
  assert.equal(periodProblem({ ...good, amountPhp: -1 }), "Enter the amount in whole pesos.");
  assert.equal(periodProblem({ ...good, amountPhp: 2.5 }), "Enter the amount in whole pesos.");
  assert.equal(periodProblem({ ...good, amountPhp: 1_000_001 }), "Enter the amount in whole pesos.");
  assert.equal(periodProblem({ ...good, endsAt: good.startsAt }), "The end date must be after the start date.");
  assert.equal(periodProblem({ ...good, startsAt: NaN }), "The end date must be after the start date.");
  assert.equal(periodProblem({ ...good, endsAt: good.startsAt + 3 * 366 * DAY }), "That's longer than 2 years. Check the dates.");
  assert.equal(periodProblem({ ...good, method: "gcash" as never }), "Unknown payment method.");
});
