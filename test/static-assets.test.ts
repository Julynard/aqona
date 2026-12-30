import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

// Fixed files are served as Workers static assets (public/): Cloudflare doesn't count those requests toward the
// daily request limit, and the Worker isn't woken for them.
const ROOT = import.meta.dirname + "/../";
const FILES = ["icon.svg", "badge.png", "icon-192.png", "og.png", "sw.js", "modal.js", "fields.js", "print-kit.js"];

test("fixed files are static assets, not Worker routes", () => {
  const config = readFileSync(ROOT + "wrangler.jsonc", "utf8");
  assert.match(config, /"assets":\s*\{\s*"directory":\s*"\.\/public"/);
  const index = readFileSync(ROOT + "src/index.ts", "utf8");
  for (const f of FILES) {
    assert.ok(existsSync(ROOT + "public/" + f), f);
    assert.doesNotMatch(index, new RegExp(`p === "/${f.replace(".", "\\.")}"`), f);
  }
});

test("static files keep their headers", () => {
  const h = readFileSync(ROOT + "public/_headers", "utf8");
  const block = (path: string) => (h.split(/\n(?=\S)/).find((b) => b.split("\n")[0]!.trim() === path) ?? "");
  assert.match(block("/*"), /X-Content-Type-Options: nosniff/);
  assert.match(block("/*"), /Strict-Transport-Security: max-age=31536000/);
  assert.match(block("/sw.js"), /Service-Worker-Allowed: \//);
  assert.match(block("/sw.js"), /Cache-Control: no-cache/);
  for (const f of ["modal.js", "fields.js", "print-kit.js"]) assert.match(block("/" + f), /Cache-Control: public, max-age=300[\s\S]*X-Robots-Tag: noindex/, f);
});
