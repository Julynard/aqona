import { test } from "node:test";
import assert from "node:assert/strict";
import { parseReport, REPORT_REASONS, blockReasonProblem } from "../src/moderation.ts";

test("a report needs a known reason; details are optional, trimmed and at most 500 characters", () => {
  assert.deepEqual(Object.keys(REPORT_REASONS), ["fake", "offensive", "spam", "other"]);
  assert.equal(REPORT_REASONS.fake, "It's fake or a scam");
  assert.deepEqual(parseReport({ reason: "fake" }), { ok: true, reason: "fake", details: "" });
  assert.deepEqual(parseReport({ reason: "spam", details: "  x  " }), { ok: true, reason: "spam", details: "x" });
  assert.deepEqual(parseReport({ reason: "other", details: "a\u0000b\u0007c\nd" }), { ok: true, reason: "other", details: "abc\nd" });
  assert.deepEqual(parseReport({ reason: "offensive", details: "x".repeat(500) }), { ok: true, reason: "offensive", details: "x".repeat(500) });
  assert.deepEqual(parseReport({ reason: "offensive", details: "x".repeat(501) }), { ok: false, error: "Keep the details under 500 characters." });
  assert.deepEqual(parseReport({ reason: "spam", details: 5 }), { ok: false, error: "Keep the details under 500 characters." });
  for (const bad of [{ reason: "nope" }, {}, null, "fake", { reason: "toString" }]) assert.deepEqual(parseReport(bad), { ok: false, error: "Pick what's wrong." }, JSON.stringify(bad));
});

test("turning a shop off needs a short reason", () => {
  const msg = "Say why, in 200 characters or less.";
  for (const bad of ["", "   ", null, 5, "x".repeat(201)]) assert.equal(blockReasonProblem(bad), msg, JSON.stringify(bad));
  assert.equal(blockReasonProblem("Fake shop asking for GCash"), null);
  assert.equal(blockReasonProblem("x".repeat(200)), null);
});
