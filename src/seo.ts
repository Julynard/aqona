// What search engines and AI tools read: robots.txt, the sitemap, and which pages may be indexed.
// Pure (no page imports), so Node tests can load it. `origin` never ends in "/".
import { safeJson } from "./html.ts";
import { FREE_LIMITS, MAX_LIMITS, PRICES, PRO_LIMITS } from "./plans.ts";
import { MAX_TICKETS_PER_DAY } from "./queue-core.ts";
import type { Limits } from "./plans.ts";

/** The only paths search engines may index. Everything else (app, login, queues, tickets, invites, API) gets noindex. */
const INDEXABLE: ReadonlySet<string> = new Set(["/", "/about", "/privacy", "/llms.txt", "/og.png", "/icon.svg", "/robots.txt", "/sitemap.xml"]);

export const isIndexable = (path: string): boolean => INDEXABLE.has(path);

/**
 * Crawlers may read every page. Private pages are kept out of results with an X-Robots-Tag header instead of
 * Disallow: QR links are shared publicly, and a page Google may not crawl can still be listed from links.
 */
export const robotsTxt = (origin: string): string =>
  `User-agent: *\nDisallow: /api/\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`;

export const sitemapXml = (origin: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  ["/", "/about", "/privacy"].map((p) => `  <url><loc>${origin}${p}</loc></url>\n`).join("") +
  `</urlset>\n`;

/**
 * Search-engine ownership files: Google Search Console ("HTML file" method) and Bing Webmaster Tools
 * (BingSiteAuth.xml). Each must stay up, or that tool loses verification. Paths are case-sensitive.
 */
const VERIFY_FILES: Readonly<Record<string, { body: string; type: string }>> = {
  "/google6c36e82202683811.html": { body: "google-site-verification: google6c36e82202683811.html", type: "text/html; charset=utf-8" },
  "/BingSiteAuth.xml": { body: '<?xml version="1.0"?>\n<users>\n\t<user>91668FEE5F03EBAA76B85F6A51317AD1</user>\n</users>', type: "application/xml" },
};

/** The verification file served at `path`, or null if `path` isn't one. */
export const siteVerificationFile = (path: string): { body: string; type: string } | null =>
  Object.hasOwn(VERIFY_FILES, path) ? VERIFY_FILES[path]! : null;

/** The same response with `X-Robots-Tag: noindex` when `path` isn't public (WebSocket upgrades untouched). */
export function withRobotsHeader(res: Response, path: string): Response {
  if (res.status === 101 || isIndexable(path)) return res;
  const out = new Response(res.body, res);
  out.headers.set("X-Robots-Tag", "noindex");
  return out;
}

// ---------- What Aqona is, for search engines and AI tools ----------

/** One description of Aqona, used the same way in the meta description, the structured data and llms.txt. */
export const BRAND_LINE = "Aqona: free QR queue alerts for Philippine shops. No app, no sign-up, no phone number.";

/** The home page FAQ, word for word (test/seo.test.ts checks it against home.html). */
export const FAQ: readonly { q: string; a: string }[] = [
  { q: "Do customers need to install an app?", a: "No. They scan the QR and the ticket opens in their browser. No sign-up and no phone number." },
  { q: "What if a customer has no phone?", a: "Their number is still yours to call out loud. Many shops keep a few paper tickets or discs for them." },
  { q: "Do alerts work on iPhone?", a: "Yes, while the page is open. For alerts on a locked iPhone, the customer adds the ticket to their Home Screen first; the page shows how." },
  { q: "What if our internet goes down?", a: "Staff need a connection to notify. Customers can still see their number, so calling it out works as a backup." },
  { q: "Is it really free?", a: "Yes. The Free plan has no time limit and needs no card. Pro (₱299 a month) and Max (₱999 a month) add counters, staff, branding and reports." },
  { q: "What do you store?", a: "Your name and email, and your queue names. For customers, the optional first name and, if they allow alerts, their phone's push address. Both are deleted every night." },
];

const peso = (n: number): string => "₱" + n.toLocaleString("en-US");
const counters = (l: Limits): string => `up to ${l.queues} counter${l.queues === 1 ? "" : "s"}`;
const team = (l: Limits): string => (l.people === null ? "unlimited staff" : `owner + ${l.people - 1} staff`);
const SOON = "Coming soon: paid plans aren't on sale yet.";
const PLAN_LINES = {
  free: `${counters(FREE_LIMITS)}, ${team(FREE_LIMITS)}, ${FREE_LIMITS.softTicketsPerDay} tickets a day included (the queue keeps going on busy days), display screen`,
  pro: `${counters(PRO_LIMITS)}, ${team(PRO_LIMITS)}, up to ${MAX_TICKETS_PER_DAY} tickets a day per counter, your branding, reports, activity log`,
  max: `${counters(MAX_LIMITS)}, ${team(MAX_LIMITS)}, one QR for a whole food park, branches (coming soon)`,
};

/** JSON-LD for the home page, escaped for pasting inside <script type="application/ld+json">. */
export function homeJsonLd(origin: string): string {
  const home = origin + "/";
  const offer = (name: string, month: number, description: string) =>
    ({ "@type": "Offer", name, price: String(month), priceCurrency: "PHP", description });
  return safeJson({
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Organization", "@id": home + "#org", name: "Aqona", url: home, logo: origin + "/icon.svg" },
      { "@type": "WebSite", "@id": home + "#site", name: "Aqona", alternateName: "Ako na!", url: home, inLanguage: "en-PH", publisher: { "@id": home + "#org" } },
      {
        "@type": "SoftwareApplication", name: "Aqona", url: home, description: BRAND_LINE,
        applicationCategory: "BusinessApplication", operatingSystem: "Web browser",
        areaServed: { "@type": "Country", name: "Philippines" }, publisher: { "@id": home + "#org" },
        offers: [
          offer("Free", PRICES.free.month, `No time limit, no card: ${PLAN_LINES.free}.`),
          offer("Pro", PRICES.pro.month, `${peso(PRICES.pro.month)} a month: ${PLAN_LINES.pro}. ${SOON}`),
          offer("Max", PRICES.max.month, `${peso(PRICES.max.month)} a month: ${PLAN_LINES.max}. ${SOON}`),
        ],
      },
      {
        "@type": "FAQPage",
        mainEntity: FAQ.map(({ q, a }) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
      },
    ],
  });
}

/** /llms.txt (llmstxt.org): a plain summary AI tools can read and quote. Facts only. */
export function llmsTxt(origin: string): string {
  return `# Aqona

> ${BRAND_LINE}

Aqona replaces restaurant pagers and buzzer discs with the customer's own phone. The name comes from the Filipino "Ako na!" ("my turn").

## How it works
1. The shop prints one QR code and puts it at the counter.
2. Customers scan it, optionally type a first name, and tap "Take a number". The ticket opens in their phone's browser.
3. Staff tap "Notify" on the counter page. The customer's phone flashes and beeps (Android phones also vibrate) and, if alerts are allowed, shows a lock-screen alert.

Customers see their number, their place in line and an estimated wait. A shop can also show "Now calling" on a TV display screen.

## Who it's for
Milk tea and coffee shops, food stalls and food parks, restaurants, bakeries, clinics and dentists, diagnostic labs, pharmacies, barbers and salons, spas, car washes, repair shops, laundry shops, pet groomers, banks and remittance centers, government offices, school registrars, and events in the Philippines.

## Plans (Philippine pesos)
- Free, ${peso(PRICES.free.month)}: ${PLAN_LINES.free}. No time limit, no card.
- Pro, ${peso(PRICES.pro.month)} a month or ${peso(PRICES.pro.year)} a year: ${PLAN_LINES.pro}. Paid plans are coming soon.
- Max, ${peso(PRICES.max.month)} a month or ${peso(PRICES.max.year)} a year: ${PLAN_LINES.max}. Paid plans are coming soon.

## Privacy
Customers never sign up and never give a phone number; Aqona sends no SMS. Customer data is an optional first name and, if alerts are allowed, the phone's push address; both are deleted when the queue starts a new day (every night by default). Shop owners and staff sign in with an account; there are no passwords.

## Limits
- Customers need their own phone with mobile data or Wi-Fi. Shops can still call the number out loud for anyone without one.
- On iPhone, lock-screen alerts need the ticket added to the Home Screen first; the page shows how.
- Staff need an internet connection to notify.

## Links
- [Home](${origin}/): what Aqona does, plans and FAQ
- [About](${origin}/about): why Aqona exists, the name, and what we promise
- [Sign up or sign in](${origin}/login): free, takes about a minute
- [Privacy notice](${origin}/privacy)
`;
}
