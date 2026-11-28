// The pages run under a strict script policy (src/security.ts): only our own <script> tags run. Inline event
// handlers (onclick="…"), javascript: links and eval are refused by the browser, so a page that still had one
// would have a dead button. Buttons say which action they run (data-click="name", data-change, data-input,
// data-submit) and each page lists the actions it allows in `const ACTIONS = { … }`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const DIR = import.meta.dirname + "/../src/pages/";
const pages = readdirSync(DIR).filter((f) => f.endsWith(".html")).map((f) => ({ f, s: readFileSync(DIR + f, "utf8") }));

test("no page has inline event handlers, javascript: links or eval", () => {
  for (const { f, s } of pages) {
    assert.deepEqual(s.match(/\son[a-z]+\s*=/gi) ?? [], [], `${f}: inline handler`);
    assert.equal(/javascript:/i.test(s), false, `${f}: javascript: link`);
    assert.equal(/\beval\(|new Function\(|setTimeout\(\s*['"]|setInterval\(\s*['"]/.test(s), false, `${f}: code from a string`);
  }
});

test("every action a page uses is in its ACTIONS list, and every listed action is used", () => {
  for (const { f, s } of pages) {
    const used = new Set([...s.matchAll(/data-(?:click|change|input|submit)=\\?["']([A-Za-z]+)/g)].map((m) => m[1]!));
    // One entry per line, two spaces in: "  name," or "  name: (el, e) => …,"; the list ends with "};" on its own line.
    const list = s.match(/const ACTIONS = \{\n([\s\S]*?)\n\};/);
    if (!used.size) { assert.equal(list, null, `${f}: ACTIONS without any data-click`); continue; }
    assert.ok(list, `${f}: uses actions but has no ACTIONS list`);
    const listed = new Set([...list[1]!.matchAll(/^ {2}([A-Za-z]+)\b/gm)].map((m) => m[1]!));
    for (const a of used) assert.ok(listed.has(a), `${f}: action "${a}" is not in ACTIONS`);
    for (const a of listed) assert.ok(used.has(a), `${f}: ACTIONS has "${a}" but nothing uses it`);
  }
});

test("every script tag in a page template carries the nonce placeholder (filled before any user text goes in)", () => {
  for (const { f, s } of pages) {
    // (Data blocks such as JSON-LD aren't run, so they need no nonce.)
    for (const tag of (s.match(/<script\b[^>]*>/g) ?? []).filter((t) => !/type="application\/ld\+json"/.test(t))) assert.match(tag, /\snonce="__NONCE__"/, `${f}: ${tag}`);
  }
});

test("each page wires its actions before anything else runs, so one failing line can't kill every button", () => {
  for (const { f, s } of pages) {
    const at = s.indexOf("const ACTIONS = {");
    if (at < 0) continue;
    const script = s.lastIndexOf("<script", at);
    const before = s.slice(s.indexOf(">", script) + 1, at);
    // Only comments and blank lines may come before the action list.
    assert.equal(before.replace(/\/\/[^\n]*/g, "").trim(), "", `${f}: code before ACTIONS`);
  }
});
