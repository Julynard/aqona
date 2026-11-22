import { test } from "node:test";
import assert from "node:assert/strict";
import { isIndexable, robotsTxt, sitemapXml, withRobotsHeader } from "../src/seo.ts";

const O = "https://x.test";

test("robots.txt allows crawling, blocks only the API, and points to the sitemap", () => {
  const r = robotsTxt(O);
  assert.match(r, /User-agent: \*/);
  assert.match(r, /Disallow: \/api\//);
  assert.match(r, /Sitemap: https:\/\/x\.test\/sitemap\.xml/);
  // Private pages are kept out with a noindex header, not Disallow: Google can't see a noindex it may not crawl.
  assert.doesNotMatch(r, /Disallow: \/(q|t|app|login|invite)/);
});

test("the sitemap lists only the home page and the privacy notice, as absolute URLs", () => {
  const s = sitemapXml(O);
  assert.ok(s.startsWith("<?xml"));
  assert.deepEqual([...s.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]), ["https://x.test/", "https://x.test/privacy"]);
  assert.doesNotMatch(s, /https:\/\/[^<]*\/\//);
});

test("only the public site is indexable", () => {
  for (const p of ["/", "/privacy", "/llms.txt", "/og.png", "/icon.svg", "/robots.txt", "/sitemap.xml"]) assert.equal(isIndexable(p), true, p);
  for (const p of ["/app", "/login", "/start", "/invite/abc", "/q/anas", "/q/anas/qr", "/q/anas/display", "/q/anas/staff",
    "/t/abcdef123456", "/manifest/x.json", "/api/auth/session", "/nope", "/privacy/"]) assert.equal(isIndexable(p), false, p);
});

test("private responses get a noindex header; status and body are kept", async () => {
  const res = withRobotsHeader(new Response("hi", { status: 201 }), "/q/anas");
  assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
  assert.equal(res.status, 201);
  assert.equal(await res.text(), "hi");
  assert.equal(withRobotsHeader(new Response("hi"), "/").headers.get("X-Robots-Tag"), null);
});
