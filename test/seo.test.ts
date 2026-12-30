import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BRAND_LINE, FAQ, homeJsonLd, isIndexable, llmsTxt, robotsTxt, siteVerificationFile, sitemapXml, withRobotsHeader } from "../src/seo.ts";
import { FREE_LIMITS, PRICES } from "../src/plans.ts";
import { MAX_TICKETS_PER_DAY } from "../src/queue-core.ts";

const O = "https://x.test";

test("robots.txt allows crawling, blocks only the API, and points to the sitemap", () => {
  const r = robotsTxt(O);
  assert.match(r, /User-agent: \*/);
  assert.match(r, /Disallow: \/api\//);
  assert.match(r, /Sitemap: https:\/\/x\.test\/sitemap\.xml/);
  // Private pages are kept out with a noindex header, not Disallow: Google can't see a noindex it may not crawl.
  assert.doesNotMatch(r, /Disallow: \/(q|t|app|login|invite)/);
});

test("the sitemap lists only the home, about and privacy pages, as absolute URLs", () => {
  const s = sitemapXml(O);
  assert.ok(s.startsWith("<?xml"));
  assert.deepEqual([...s.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]), ["https://x.test/", "https://x.test/about", "https://x.test/privacy"]);
  assert.doesNotMatch(s, /https:\/\/[^<]*\/\//);
});

test("only the public site is indexable", () => {
  for (const p of ["/", "/privacy", "/about", "/llms.txt", "/og.png", "/icon.svg", "/robots.txt", "/sitemap.xml"]) assert.equal(isIndexable(p), true, p);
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

// ---------- structured data, llms.txt, prices ----------
const HOME = readFileSync("src/pages/home.html", "utf8");
const STAFF = readFileSync("src/pages/staff.html", "utf8");
type Node = Record<string, unknown> & { "@type": string };

test("the FAQ data matches the visible FAQ on the home page word for word", () => {
  assert.equal(FAQ.length, 6);
  for (const { q, a } of FAQ) {
    assert.ok(HOME.includes(q), q);
    assert.ok(HOME.includes(a), a);
  }
});

test("the pages show the prices in plans.ts", () => {
  for (const p of [PRICES.pro.month, PRICES.max.month]) assert.ok(HOME.includes("₱" + p), String(p));
  for (const p of [PRICES.pro.year, PRICES.max.year]) assert.ok(STAFF.includes("₱" + p.toLocaleString("en-US")), String(p));
});

test("branches aren't built yet, so every plan list that names them says coming soon", () => {
  const app = readFileSync("src/pages/app.html", "utf8");
  assert.ok(HOME.includes("Several branches in one account (coming soon)"));
  for (const [name, text] of Object.entries({ HOME, STAFF, app, llms: llmsTxt(O), jsonLd: homeJsonLd(O) })) {
    // The billing page keeps a plain "Branches" and adds the words through its NOT_YET list.
    const bare = text.replace(/'Branches'/g, "").match(/branches(?! in one account \(coming soon\)| \(coming soon\)| are coming soon).{0,40}/gi) ?? [];
    assert.deepEqual(bare, [], name);
  }
  assert.match(STAFF, /NOT_YET = \['Branches'\]/);
  assert.match(STAFF, /NOT_YET\.includes\(t\) \? ' <span class="soon">· coming soon/);
});

test("ticket limits on the pages match the code: soft 300 on Free, hard cap per counter on every plan", () => {
  assert.ok(HOME.includes(`${FREE_LIMITS.softTicketsPerDay} tickets a day included. Busy day? Your queue keeps going.`));
  assert.ok(HOME.includes(`Up to ${MAX_TICKETS_PER_DAY} tickets a day per counter`));
  assert.ok(STAFF.includes(`Up to ${MAX_TICKETS_PER_DAY} tickets a day`));
  assert.ok(llmsTxt(O).includes(`up to ${MAX_TICKETS_PER_DAY} tickets a day per counter`));
  for (const page of [HOME, STAFF, llmsTxt(O), homeJsonLd(O)]) assert.ok(!/unlimited tickets|never turned away/i.test(page));
});

test("the home page never promises vibration on every phone or alerts on any locked phone", () => {
  // iPhones can't vibrate from a web page, and lock-screen alerts need permission (and Home Screen on iPhone).
  for (const page of [HOME, llmsTxt(O)]) assert.ok(!/beeps and vibrates|vibrates, even when locked|sound and vibration|flashes, beeps, vibrates/i.test(page));
});

test("the Made for strip lists kinds of business, not made-up shops", () => {
  for (const s of ["Loved by busy counters", "Shops that say", "Kanto Coffee", "Sunrise Family Clinic", "Barrio Barbers"]) assert.ok(!HOME.includes(s), s);
});

test("structured data describes the shop, the site, the app with its prices, and the FAQ", () => {
  const graph = (JSON.parse(homeJsonLd(O)) as { "@graph": Node[] })["@graph"];
  const byType = (t: string): Node => graph.find((n) => n["@type"] === t)!;
  assert.deepEqual(graph.map((n) => n["@type"]).sort(), ["FAQPage", "Organization", "SoftwareApplication", "WebSite"]);
  const app = byType("SoftwareApplication");
  const offers = app.offers as { price: string; priceCurrency: string }[];
  assert.deepEqual(offers.map((o) => o.price), ["0", "299", "999"]);
  assert.ok(offers.every((o) => o.priceCurrency === "PHP"));
  assert.equal(app.description, BRAND_LINE);
  assert.equal((byType("FAQPage").mainEntity as unknown[]).length, 6);
  const links = JSON.stringify(graph).match(/"(?:url|logo)":"[^"]*"/g)!;
  assert.ok(links.length >= 3);
  for (const l of links) assert.ok(l.split('":"')[1]!.startsWith(O), l);
});

test("structured data has nothing made up and can't close its script tag", () => {
  const s = homeJsonLd(O);
  assert.doesNotMatch(s, /</);
  for (const bad of ["aggregateRating", "review", "sameAs", "@aqona"]) assert.ok(!s.includes(bad), bad);
});

test("llms.txt gives AI tools the facts and the links", () => {
  const t = llmsTxt(O);
  assert.ok(t.startsWith("# Aqona\n"));
  assert.ok(t.includes("> " + BRAND_LINE));
  for (const s of ["₱299", "₱999", "coming soon", O + "/", O + "/about", O + "/privacy", O + "/login"]) assert.ok(t.includes(s), s);
});

test("the home page head has a canonical URL, a link preview card and the structured data", () => {
  for (const tag of [
    '<link rel="canonical" href="__ORIGIN__/">',
    '<meta property="og:image" content="__ORIGIN__/og.png">',
    '<meta property="og:url" content="__ORIGIN__/">',
    '<meta name="twitter:card" content="summary_large_image">',
    '<script type="application/ld+json">__JSONLD__</script>',
    '<meta property="og:locale" content="en_PH">',
  ]) assert.ok(HOME.includes(tag), tag);
  const title = HOME.match(/<title>([^<]*)<\/title>/)![1]!;
  assert.match(title, /queue/i);
  assert.match(title, /Philippine/);
  assert.match(title, /Ako na!/);
  assert.ok(title.length <= 60, title);
  assert.equal(HOME.match(/<meta name="description" content="([^"]*)">/)![1], BRAND_LINE);
});

test("what customer data is kept is stated the way the privacy notice states it", () => {
  // privacy.html: an optional first name and, if alerts are allowed, the browser's push address; deleted at the new day.
  const stored = FAQ.find((f) => f.q === "What do you store?")!.a;
  for (const text of [stored, llmsTxt(O)]) {
    assert.match(text, /push address/);
    assert.doesNotMatch(text, /only (the|customer data is an) optional first name/i);
  }
});

test("Google Search Console's verification file is served at its exact path, as HTML", () => {
  assert.deepEqual(siteVerificationFile("/google6c36e82202683811.html"), { body: "google-site-verification: google6c36e82202683811.html", type: "text/html; charset=utf-8" });
  assert.equal(siteVerificationFile("/google0000000000000000.html"), null);
  assert.equal(siteVerificationFile("/"), null);
});

test("Bing Webmaster Tools' verification file is served at its exact path", () => {
  assert.deepEqual(siteVerificationFile("/BingSiteAuth.xml"), {
    body: '<?xml version="1.0"?>\n<users>\n\t<user>91668FEE5F03EBAA76B85F6A51317AD1</user>\n</users>',
    type: "application/xml",
  });
  assert.equal(siteVerificationFile("/bingsiteauth.xml"), null);
});

test("home plan cards list windows per counter (one QR for the whole counter)", () => {
  assert.ok(HOME.includes("Up to 5 windows per counter, still 1 QR code"));
  assert.ok(HOME.includes("Up to 10 windows per counter"));
  assert.ok(!HOME.includes("Up to 5 counters, still 1 QR code"), "each counter has its own QR code");
});
