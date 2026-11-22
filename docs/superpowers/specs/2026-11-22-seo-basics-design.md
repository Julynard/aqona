# SEO and AI-search basics (design)

Date: 2026-11-22. Approved by the owner in conversation.

## Intent
The owner's goal is shops actually using Aqona, even on Free. Search engines (Google, Bing) and AI answer tools
(ChatGPT, Gemini, Perplexity, Claude, Google AI Overviews) should be able to find Aqona, describe it correctly and send
shop owners to sign up. Links shared on Facebook/Messenger should show a proper preview card. Nothing private (counters,
tickets, invites, the app) should end up in search results.

## Goals
- `robots.txt`, `sitemap.xml` and `llms.txt` served by the Worker.
- Home page: canonical link, Open Graph and Twitter tags, a 1200×630 PNG preview image, and JSON-LD
  (`Organization`, `WebSite`, `SoftwareApplication` with ₱0 / ₱299 / ₱999 offers, `FAQPage` matching the visible FAQ word for word).
- `X-Robots-Tag: noindex` on private responses: `/app`, `/login` (and `/start`), `/invite/*`, `/q/*` (including `/display`, `/qr`, `/staff`),
  `/t/*`, `/manifest/*`, `/api/*`. Not on `/` or `/privacy`.
- Unknown paths return a real 404.
- Home title tuned to include "queue system" and "Philippines" and keep "Ako na!".
- One description sentence used in the meta description, JSON-LD and `llms.txt`:
  "Aqona: free QR queue alerts for Philippine shops. No app, no sign-up, no phone number." (wording may be polished, but the same everywhere).
- Lighthouse check of the home page at phone width; fix what it flags if it's cheap (likely the Google Fonts loading).
- Light conversion check: at phone width the "Start free" button is visible without scrolling and goes to `/login`.

## Non-goals
- No new content pages (use-case landing pages wait for the `aqona.app` domain).
- No analytics, cookies or tracking.
- No domain setup or redirects.
- No "Free queue alerts by Aqona" line on the ticket or poster. It was proposed but not confirmed, so it is left out.

## Anti-goals
- No fake ratings, reviews, `aggregateRating`, user counts or testimonials in the structured data.
- No `sameAs` links until real profiles exist.
- No `Disallow` of private paths in `robots.txt`. Google can't see a noindex on a page it isn't allowed to crawl, and QR links get shared publicly.
  Only `/api/` may be disallowed.
- No new personal data collected.

## Constraints
- Every absolute URL (canonical, `og:url`, `og:image`, sitemap, JSON-LD `url`, `llms.txt` links) comes from `PUBLIC_URL`
  or the request origin, so the move to `aqona.app` needs no code change.
- Prices live in `src/plans.ts`. JSON-LD and `llms.txt` read them from there. Prices are "a starting point" and will change.
- Pages stay plain HTML with placeholder substitution. No build step and no new dependencies.
- The preview image is a committed PNG. Wrangler `rules` currently bundle only `.html/.txt/.svg` as Text, so add a `Data` rule
  for `**/*.png` (or serve it another way the builder confirms works in `wrangler dev`).

## Approaches considered
- **A. Technical basics on the current site (chosen).** Small, ships now, and carries over to the final domain unchanged.
- B. A plus a page per business type. More traffic potential, but ranking builds on the final domain, so it waits for `aqona.app`.
- C. Off-site listings and accounts (Search Console, Bing Webmaster, Facebook, Product Hunt, AlternativeTo). Mostly owner tasks; deferred with B.

## Left to the builder
- Exact title and description wording within the constraints above.
- The preview image design (brand colours from CLAUDE.md, wordmark, tagline). Render it with headless Chrome from an HTML template.
- Where the noindex header gets added (one wrapper in `src/index.ts` is the likely spot).
- `sitemap.xml` `lastmod` (omit, or use a fixed build-time value).

## Done when
- `npm test`, `npm run check` and `npm run smoke` pass.
- Under `npm run dev`, curl confirms:
  - `robots.txt` and `sitemap.xml` return 200 with absolute URLs.
  - The noindex header is on the private paths and not on `/` or `/privacy`.
  - The JSON-LD parses, and its prices match `plans.ts`.
  - `/og.png` returns `image/png`.
