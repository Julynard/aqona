import { test } from "node:test";
import assert from "node:assert/strict";
import { ACCENTS, PAPERS, DEFAULT_ACCENT, accentProblem, paperProblem, contrast, normHex, pageBrand, brandCss, LOGO_KEY, newLogoKey, isPaid } from "../src/branding.ts";

test("every ready-made colour passes the contrast rules", () => {
  for (const a of ACCENTS) assert.equal(accentProblem(a), null, a);
  for (const p of PAPERS) assert.equal(paperProblem(p), null, p);
});

test("too light a main colour or too dark a paper is refused", () => {
  assert.match(accentProblem("#FFE58A")!, /too light/);
  assert.match(paperProblem("#0B6FB8")!, /too dark/);
  assert.ok(contrast("#000000", "#FFFFFF") > 20.9);
});

test("colours are checked and written one way", () => {
  assert.equal(normHex(" #0f766e "), "#0F766E");
  assert.equal(normHex("#0F766"), null);
  assert.equal(normHex("red"), null);
  assert.equal(normHex("#0F766E;}body{display:none"), null);
  assert.equal(normHex(7), null);
});

test("branding only shows on paid plans", () => {
  const b = { accent: "#0F766E", paper: "#D3EFEA", logoKey: "ws1/0123456789abcdef01234567.png" };
  assert.deepEqual(pageBrand("free", b), { accent: null, paper: null, logo: "" });
  assert.deepEqual(pageBrand("pro", b), { accent: "#0F766E", paper: "#D3EFEA", logo: "/logo/ws1/0123456789abcdef01234567.png" });
  assert.equal(isPaid("max"), true);
  assert.equal(isPaid(null), false);
});

test("a stored colour that breaks the rules is ignored on the page", () => {
  assert.equal(pageBrand("pro", { accent: "#FFFFFF", paper: "#000000", logoKey: null }).accent, null);
  assert.equal(pageBrand("pro", { accent: "#FFFFFF", paper: "#000000", logoKey: null }).paper, null);
});

test("page style overrides only what is set and keeps the Aqona wordmark blue", () => {
  assert.equal(brandCss({ accent: null, paper: null }), "");
  const css = brandCss({ accent: "#0F766E", paper: null });
  assert.match(css, /--accent:#0F766E/);
  assert.doesNotMatch(css, /--paper/);
  assert.ok(css.includes(DEFAULT_ACCENT));
});

test("logo keys are random and only our own shape is served", () => {
  const k = newLogoKey("abc-DEF_1", "webp");
  assert.match(k, LOGO_KEY);
  assert.notEqual(k, newLogoKey("abc-DEF_1", "webp"));
  assert.doesNotMatch("../secret.png", LOGO_KEY);
  assert.doesNotMatch("ws1/0123456789abcdef01234567.svg", LOGO_KEY);
  assert.doesNotMatch(newLogoKey("a/../b", "png").split("/")[0]!, /[./]/);
});
