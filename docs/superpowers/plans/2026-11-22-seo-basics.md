# SEO and AI-search basics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Search engines and AI tools can find and correctly describe Aqona, shared links show a preview card, and private pages stay out of search.

**Architecture:** One new pure module, `src/seo.ts`, builds every SEO text (robots, sitemap, llms.txt, JSON-LD) from an origin string and from `src/plans.ts`. It also decides which paths are indexable. It imports no page files, so Node tests can load it. `src/index.ts` wires the new routes and fills `home.html` placeholders. The `fetch` wrapper adds `X-Robots-Tag` next to the existing security headers.

**Tech Stack:** Cloudflare Workers, plain HTML templates with `fill()`, `node --test`, headless Chrome for the preview image and checks.

**Spec:** `docs/superpowers/specs/2026-11-22-seo-basics-design.md`

## Global Constraints
- Every absolute URL comes from `origin` in `handle()` (`PUBLIC_URL` or the request origin, trailing `/` stripped). Never hard-code a host.
- No `Disallow` for private paths in `robots.txt`. Only `/api/`.
- Structured data must not contain `aggregateRating`, `review`, `sameAs`, user counts or an email address. `hello@aqona.app` doesn't exist yet.
- Brand line, used the same in the meta description, JSON-LD and `llms.txt`: `BRAND_LINE = "Aqona: free QR queue alerts for Philippine shops. No app, no sign-up, no phone number."`
- No new npm dependencies. No analytics, cookies or tracking.
- Pro and Max aren't on sale yet. Describe them as "coming soon" wherever they appear in machine-readable text.
- Run `npm test`, `npm run check`, `npm run smoke` (needs `npm run dev`). Never `--no-verify`.

## Review Focus
1. A signed-in visitor on `/` still gets the filled page. `forSignedIn()` must receive the filled HTML, not raw `HOME_HTML` with `__ORIGIN__` left in. Covered by the smoke check in Task 3.
2. `PUBLIC_URL` with a trailing slash must not give `https://x//sitemap.xml`. `origin` already strips it; seo tests use an origin without `/`, and the sitemap test asserts no `//` after the scheme.
3. The FAQ JSON-LD drifts from the visible FAQ after someone edits copy. A test compares each answer verbatim with `home.html` (Task 2).
4. A price change in `plans.ts` leaves the home page showing old prices. A test asserts the home page contains the `PRICES` values (Task 2).
5. A queue page (`/q/<slug>`, `/qr`, `/display`) gets indexed from a shared poster link. It must send `X-Robots-Tag: noindex` (Task 1 test + smoke).

---

### Task 1: robots.txt, sitemap.xml and noindex header

**Files:**
- Create: `src/seo.ts`
- Modify: `src/index.ts` (the `fetch` wrapper at lines 43-46; new routes next to `/icon.svg` around line 89)
- Modify: `scripts/smoke.ts` ("public site" block around lines 83-92)
- Test: `test/seo.test.ts`

**Interfaces:**
- Produces: `robotsTxt(origin: string): string`, `sitemapXml(origin: string): string`, `isIndexable(path: string): boolean`, `withRobotsHeader(res: Response, path: string): Response` (all in `src/seo.ts`).

- [ ] **Step 1: Write the failing tests** in `test/seo.test.ts` (origin `const O = "https://x.test"`):
  - `robotsTxt(O)` contains `"User-agent: *"`, `"Disallow: /api/"` and `"Sitemap: https://x.test/sitemap.xml"`. It does not match `/Disallow: \/(q|t|app|login|invite)/`.
  - `sitemapXml(O)` starts with `<?xml`. Its `<loc>` values are exactly `["https://x.test/", "https://x.test/privacy"]`. It has no `//` after `https:`.
  - `isIndexable` is true for `/`, `/privacy`, `/llms.txt`, `/og.png`, `/icon.svg`, `/robots.txt`, `/sitemap.xml`. It is false for `/app`, `/login`, `/start`, `/invite/abc`, `/q/anas`, `/q/anas/qr`, `/q/anas/display`, `/q/anas/staff`, `/t/abcdef123456`, `/manifest/x.json`, `/api/auth/session`, `/nope`, `/privacy/`.
  - `withRobotsHeader(new Response("hi", {status: 201}), "/q/anas")` has `X-Robots-Tag: noindex`, status 201 and body `"hi"`. On `"/"` the header is `null`. (Status 101 can't be built in Node; the implementation skips 101 like `withSecurityHeaders` does, untested.)
- [ ] **Step 2: Run** `node --test test/seo.test.ts`. Expected: FAIL, cannot find `../src/seo.ts`.
- [ ] **Step 3: Implement the four functions in `src/seo.ts`.**
  - `isIndexable` is an allowlist (a `Set` of the 7 public paths). Everything else is private.
  - `robotsTxt` is the 4 lines plus a blank line before `Sitemap:`.
  - `sitemapXml` is a standard `urlset` (sitemaps.org 0.9 namespace) with no `lastmod`.
  - `withRobotsHeader` copies the response like `withSecurityHeaders` does and sets `X-Robots-Tag: noindex` when not indexable.
- [ ] **Step 4: Run** `node --test test/seo.test.ts`. Expected: PASS.
- [ ] **Step 5: Wire into `src/index.ts`.**
  - `fetch` returns `withRobotsHeader(withSecurityHeaders(await handle(...), path), path)`.
  - Add routes: `/robots.txt` → `send(robotsTxt(origin), "text/plain; charset=utf-8", { "Cache-Control": "public, max-age=3600" })`. `/sitemap.xml` → the same with `application/xml`.
- [ ] **Step 6: Add smoke checks** in the public-site block:
  - `/robots.txt` and `/sitemap.xml` → 200.
  - `/sitemap.xml` body contains `B + "/privacy"`.
  - `X-Robots-Tag` is `noindex` on `/login` and on `/q/does-not-exist-zz`, and `null` on `/` and `/privacy`.
- [ ] **Step 7: Verify.** Run `npm test && npm run check`. With `npm run dev` running in the background, run `npm run smoke`. Expected: all pass.
- [ ] **Step 8: Commit** `feat(seo): robots.txt, sitemap and noindex on private pages`.

### Task 2: Structured data, llms.txt and prices

**Files:**
- Modify: `src/plans.ts` (add `PRICES`)
- Modify: `src/seo.ts`
- Modify: `src/index.ts` (route `/llms.txt`)
- Modify: `scripts/smoke.ts`
- Test: `test/seo.test.ts`

**Interfaces:**
- Consumes: `FREE_LIMITS`, `PRO_LIMITS`, `MAX_LIMITS` from `src/plans.ts`.
- Produces:
  - `PRICES: Readonly<Record<Plan, { month: number; year: number }>>` = `{ free: {month: 0, year: 0}, pro: {month: 299, year: 2990}, max: {month: 999, year: 9990} }`, in PHP.
  - In `src/seo.ts`: `BRAND_LINE: string`, `FAQ: readonly { q: string; a: string }[]`, `homeJsonLd(origin: string): string` (already `safeJson`-escaped, ready to paste inside `<script>`), `llmsTxt(origin: string): string`.

- [ ] **Step 1: Write the failing tests.**
  - `FAQ` has 6 entries. Each `q` and `a` appears verbatim in `readFileSync("src/pages/home.html", "utf8")`.
  - `home.html` contains `"₱" + PRICES.pro.month` and `"₱" + PRICES.max.month`. `staff.html` contains `PRICES.pro.year.toLocaleString("en-US")` and `PRICES.max.year.toLocaleString("en-US")`, each prefixed with `₱`.
  - `JSON.parse(homeJsonLd(O))["@graph"]`:
    - Holds types `Organization`, `WebSite`, `SoftwareApplication`, `FAQPage`.
    - The `SoftwareApplication` offers have prices `["0", "299", "999"]`, all `priceCurrency: "PHP"`, and `description` equal to `BRAND_LINE`.
    - The `FAQPage.mainEntity` length is 6.
    - Every `url` and `logo` value starts with `O`.
  - `homeJsonLd(O)` contains no `<` and none of `aggregateRating`, `review`, `sameAs` or `@aqona`.
  - `llmsTxt(O)`:
    - Starts with `"# Aqona\n"` and contains `"> " + BRAND_LINE`.
    - Contains `"₱299"`, `"₱999"` and `"coming soon"`.
    - Contains `O + "/"`, `O + "/privacy"` and `O + "/login"`.
- [ ] **Step 2: Run** `node --test test/seo.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - `PRICES` in `plans.ts`.
  - `FAQ` copied exactly from `home.html` lines 314-335 (plain text, no tags).
  - `homeJsonLd` builds one `@graph`:
    - `Organization {name "Aqona", url O+"/", logo O+"/icon.svg"}`.
    - `WebSite {name "Aqona", alternateName "Ako na!", url, inLanguage "en-PH"}`.
    - `SoftwareApplication {name, url, description BRAND_LINE, applicationCategory "BusinessApplication", operatingSystem "Web browser", areaServed {"@type":"Country","name":"Philippines"}, offers [...]}`.
    - `FAQPage {mainEntity: Question/acceptedAnswer}`.
    - Offers: each is `{ "@type": "Offer", name, price: String(month), priceCurrency: "PHP", description }`. Free's description says the limits from `FREE_LIMITS` (1 counter, owner + 2 staff). Pro and Max say "Coming soon. Paid plans aren't on sale yet." plus their counters.
    - Return `safeJson(graph)` (import from `src/html.ts`).
  - `llmsTxt` follows the llmstxt.org shape:
    - `# Aqona`, then a `>` summary, then short sections: what it does, how it works (3 steps), who it's for (the shop types from CLAUDE.md), plans and prices from `PRICES`/limits, privacy (no phone number, optional first name cleared nightly), honest limits (needs the customer's phone with data, iPhone lock-screen alerts need Add to Home Screen).
    - Then `## Links` with home, privacy and sign up.
    - Facts only from CLAUDE.md and the home page.
- [ ] **Step 4: Run** `node --test test/seo.test.ts`. Expected: PASS.
- [ ] **Step 5: Add the `/llms.txt` route** (`text/plain; charset=utf-8`, public cache 3600). Add a smoke check: 200 and body starts with `# Aqona`.
- [ ] **Step 6: Verify.** Run `npm test && npm run check && npm run smoke`. Expected: all pass.
- [ ] **Step 7: Commit** `feat(seo): structured data, llms.txt and one place for prices`.

### Task 3: Home page head and the link-preview image

**Files:**
- Create: `scripts/og-card.html` (1200×630 template; build-time only, not served)
- Create: `src/pages/og.png` (rendered from the template, committed)
- Modify: `wrangler.jsonc:16` (add rule `{ "type": "Data", "globs": ["**/*.png"], "fallthrough": true }`)
- Modify: `src/types.d.ts` (declare `*.png` as `ArrayBuffer`)
- Modify: `src/pages/home.html` (`<head>`, lines 3-4 and new tags)
- Modify: `src/index.ts` (home route line 61, `/og.png` route)
- Modify: `scripts/smoke.ts`
- Test: `test/seo.test.ts`

**Interfaces:**
- Consumes: `homeJsonLd(origin)`, `BRAND_LINE` from Task 2.

- [ ] **Step 1: Write the failing test.** `home.html` contains:
  - `<link rel="canonical" href="__ORIGIN__/">`
  - `<meta property="og:image" content="__ORIGIN__/og.png">`
  - `<meta property="og:url" content="__ORIGIN__/">`
  - `<meta name="twitter:card" content="summary_large_image">`
  - `<script type="application/ld+json">__JSONLD__</script>`
  - `<meta property="og:locale" content="en_PH">`

  Its `<title>` matches `/queue/i`, `/Philippine/` and `/Ako na!/`. Its meta description content equals `BRAND_LINE`.
- [ ] **Step 2: Run** `node --test test/seo.test.ts`. Expected: FAIL.
- [ ] **Step 3: Edit the `home.html` head.**
  - Title (≤ 60 chars), e.g. `Aqona · Free QR queue system for Philippine shops · Ako na!`.
  - Meta description = `BRAND_LINE`.
  - Canonical; `og:type website`, `og:site_name Aqona`, `og:title`, `og:description`, `og:url`, `og:image`, `og:image:width 1200`, `og:image:height 630`, `og:image:alt`, `og:locale en_PH`.
  - `twitter:card`.
  - The JSON-LD script.
- [ ] **Step 4: Fill the home page in `src/index.ts`.**
  - `const home = fill(HOME_HTML, { ORIGIN: origin, JSONLD: homeJsonLd(origin) })`.
  - Pass `home` to both `forSignedIn(home)` and `html(home)`.
- [ ] **Step 5: Make the image.**
  - `scripts/og-card.html` is a 1200×630 card in the brand look (from CLAUDE.md):
    - Ground #E9EDF1, ink #0A2A4A, accent #0B6FB8.
    - Wordmark "aqo" in the accent and "na" in ink.
    - Anton "Ako na!", plus the line "Free QR queue alerts for Philippine shops" and "No app · No sign-up · No phone number".
    - Fonts from Google Fonts.
  - Render: `google-chrome --headless=new --hide-scrollbars --window-size=1200,630 --virtual-time-budget=4000 --screenshot=src/pages/og.png scripts/og-card.html`. Open the PNG and check it looks right. Keep it under 300 KB.
- [ ] **Step 6: Serve it.**
  - Add the wrangler Data rule and the `*.png` module declaration.
  - `import OG_PNG from "./pages/og.png"`.
  - Route `/og.png` → `send(OG_PNG, "image/png", { "Cache-Control": "public, max-age=86400" })`.
  - Run `npm run check`. If `wrangler types --check` reports the generated types are stale, run `npm run types` and commit `worker-configuration.d.ts`.
- [ ] **Step 7: Add smoke checks.**
  - `/og.png` → 200 and `image/png`.
  - `/` body contains `href="${B}/"` (canonical filled) and no `__ORIGIN__` or `__JSONLD__`.
  - JSON-LD extracted with `/<script type="application\/ld\+json">([\s\S]*?)<\/script>/` parses with `JSON.parse`.
  - Signed-in: after the owner signs up (where `COOKIE` is set), `/` fetched with the cookie contains no `__ORIGIN__`.
- [ ] **Step 8: Verify.** Run `npm test && npm run check && npm run smoke`. Expected: all pass.
- [ ] **Step 9: Commit** `feat(seo): link preview card, canonical and structured data on the home page`.

### Task 4: Speed and phone check

**Files:**
- Modify: only what the findings need (likely `src/pages/home.html` `<head>`).

- [ ] **Step 1: Run Lighthouse** against `npm run dev`:
  `npx -y lighthouse@12 http://127.0.0.1:8787/ --form-factor=mobile --screenEmulation.mobile --only-categories=performance,seo,accessibility,best-practices --chrome-flags="--headless=new" --output=json --output-path=<scratchpad>/lh.json --quiet`
  Record the four scores and the failed audits. If `npx` can't run Lighthouse, use the `cloudflare:web-perf` skill instead and record that.
- [ ] **Step 2: Fix the cheap items only.** A cheap fix is under about 20 lines with no visible design change. Example: Google Fonts loading, e.g. trimming unused Inter weights. List anything bigger for the PR description instead of fixing it. The SEO category must have no failed audits except ones caused by local `http`.
- [ ] **Step 3: Phone check.**
  - Run `google-chrome --headless=new --window-size=390,844 --virtual-time-budget=4000 --screenshot=<scratchpad>/home-390.png http://127.0.0.1:8787/`.
  - Confirm the "Get your QR" button is visible without scrolling and no part of the page scrolls sideways.
  - Confirm `/start` sends a signed-out visitor to `/login` (`curl -sI`).
- [ ] **Step 4: Verify.** Run `npm test && npm run check && npm run smoke`. Expected: all pass. Re-run Lighthouse if anything changed and record the before and after scores.
- [ ] **Step 5: Commit** (only if files changed) `perf(home): <what was fixed>`.

### Finish
- Open the PR with the template at `~/.claude/templates/pr-template.md`, following the global CLAUDE.md rules.
  - Test cases: open `/` → check page source; share-preview check; `/q/<slug>` header.
  - Related: no JIRA. Link this spec.
  - Note for the owner: after deploy, add the site to Google Search Console and Bing Webmaster Tools and submit `/sitemap.xml`.
