// Customer pages carry their words in both languages: const WORDS = { en: { … }, fil: { … } }, one
// `key: '…',` per line. A key missing in Taglish would leave an English line on a Taglish page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { REPORT_REASONS } from "../src/moderation.ts";

const PAGES = ["customer.html", "report.html", "unavailable.html", "display.html", "notfound.html", "pick.html"];

function words(page: string): { en: Map<string, string>; fil: Map<string, string> } {
  const block = page.match(/const WORDS = \{\n([\s\S]*?)\n\};/)?.[1];
  assert.ok(block, "no WORDS block");
  const part = (lang: string) => {
    const body = block.match(new RegExp(`^  ${lang}: \\{\\n([\\s\\S]*?)\\n  \\},?$`, "m"))?.[1] ?? "";
    // Every line must read as one entry: a line the pattern can't read would hide a missing word.
    for (const line of body.split("\n")) assert.match(line, /^ {4}([A-Za-z0-9]+): (['"`])(.*)\2,$/, `can't read: ${line}`);
    return new Map([...body.matchAll(/^ {4}([A-Za-z0-9]+): (['"`])(.*)\2,$/gm)].map((m) => [m[1]!, m[3]!]));
  };
  return { en: part("en"), fil: part("fil") };
}

for (const f of PAGES) {
  test(`${f}: every line exists in English and Taglish`, () => {
    const s = readFileSync(import.meta.dirname + "/../src/pages/" + f, "utf8");
    const { en, fil } = words(s);
    assert.ok(en.size > 0, "no English words");
    assert.deepEqual([...fil.keys()].sort(), [...en.keys()].sort(), "same keys");
    for (const [k, v] of [...en, ...fil]) assert.ok(v.trim(), `${k} is empty`);
    for (const m of s.matchAll(/data-t="([A-Za-z0-9]+)"/g)) assert.ok(en.has(m[1]!), `data-t="${m[1]}" has no words`);
    for (const m of s.matchAll(/\bt\('([A-Za-z0-9]+)'/g)) assert.ok(en.has(m[1]!), `t('${m[1]}') has no words`);
  });
}

test("every report reason has words in both languages", () => {
  const { en, fil } = words(readFileSync(import.meta.dirname + "/../src/pages/report.html", "utf8"));
  for (const k of Object.keys(REPORT_REASONS)) assert.ok(en.has(k) && fil.has(k), k);
});

test("the customer page's built keys (finished screens, join errors) all have words", () => {
  const { en } = words(readFileSync(import.meta.dirname + "/../src/pages/customer.html", "utf8"));
  for (const st of ["done", "reset", "gone", "closed"]) assert.ok(en.has(st + "Title") && en.has(st + "Msg"), st);
  for (const k of ["errPaused", "errFull", "errBusy", "errCheck", "errJoin", "errCode", "errNoLoc", "errAway", "errOffline"]) assert.ok(en.has(k), k);
});

// D9: customer pages never say "shop" (clinics, offices and events use Aqona too); they use the place's name instead.
for (const f of PAGES) {
  test(`${f}: no "shop" in what customers read`, () => {
    const s = readFileSync(import.meta.dirname + "/../src/pages/" + f, "utf8");
    const { en, fil } = words(s);
    for (const [k, v] of [...en, ...fil]) assert.doesNotMatch(v, /\bshop\b/i, k);
    const html = s.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<style[\s\S]*?<\/style>/g, "");
    assert.doesNotMatch(html, />[^<]*\bshop\b[^<]*</i);
  });
}
