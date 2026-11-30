// Customer pages carry their words in both languages: const WORDS = { en: { … }, fil: { … } }, one
// `key: '…',` per line. A key missing in Taglish would leave an English line on a Taglish page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const PAGES = ["customer.html", "report.html", "unavailable.html", "display.html"];

function words(page: string): { en: Map<string, string>; fil: Map<string, string> } {
  const block = page.match(/const WORDS = \{\n([\s\S]*?)\n\};/)?.[1];
  assert.ok(block, "no WORDS block");
  const part = (lang: string) => {
    const body = block.match(new RegExp(`^  ${lang}: \\{\\n([\\s\\S]*?)\\n  \\},?$`, "m"))?.[1] ?? "";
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
