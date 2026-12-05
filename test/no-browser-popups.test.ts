import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

// The browser's alert(), confirm() and prompt() show the site's address and can't be styled; pages use Aqona's own
// pop-up instead (src/pages/modal.txt, served as /modal.js).
const DIR = import.meta.dirname + "/../src/pages/";
const pages = readdirSync(DIR).filter((f) => f.endsWith(".html")).map((f) => ({ f, s: readFileSync(DIR + f, "utf8") }));

test("no page uses the browser's alert, confirm or prompt", () => {
  for (const { f, s } of pages) {
    const hits = s.split("\n").map((l, i) => [i + 1, l] as const).filter(([, l]) => /(^|[^\w.$])(window\.)?(alert|confirm|prompt)\s*\(/.test(l) && !/^\s*\/\//.test(l));
    assert.deepEqual(hits.map(([n, l]) => `${f}:${n}: ${l.trim().slice(0, 80)}`), [], f);
  }
});

test("pages that need a pop-up load Aqona's", () => {
  for (const f of ["staff.html", "app.html", "admin.html"]) {
    const s = pages.find((p) => p.f === f)!.s;
    assert.match(s, /<script nonce="__NONCE__" src="\/modal\.js"><\/script>/, f);
  }
});
