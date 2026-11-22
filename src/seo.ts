// What search engines and AI tools read: robots.txt, the sitemap, and which pages may be indexed.
// Pure (no page imports), so Node tests can load it. `origin` never ends in "/".

/** The only paths search engines may index. Everything else (app, login, queues, tickets, invites, API) gets noindex. */
const INDEXABLE: ReadonlySet<string> = new Set(["/", "/privacy", "/llms.txt", "/og.png", "/icon.svg", "/robots.txt", "/sitemap.xml"]);

export const isIndexable = (path: string): boolean => INDEXABLE.has(path);

/**
 * Crawlers may read every page. Private pages are kept out of results with an X-Robots-Tag header instead of
 * Disallow: QR links are shared publicly, and a page Google may not crawl can still be listed from links.
 */
export const robotsTxt = (origin: string): string =>
  `User-agent: *\nDisallow: /api/\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`;

export const sitemapXml = (origin: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  ["/", "/privacy"].map((p) => `  <url><loc>${origin}${p}</loc></url>\n`).join("") +
  `</urlset>\n`;

/** The same response with `X-Robots-Tag: noindex` when `path` isn't public (WebSocket upgrades untouched). */
export function withRobotsHeader(res: Response, path: string): Response {
  if (res.status === 101 || isIndexable(path)) return res;
  const out = new Response(res.body, res);
  out.headers.set("X-Robots-Tag", "noindex");
  return out;
}
