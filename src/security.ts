// Browser-side protection added to every response, and the cross-site request check for signed-in calls.

/**
 * Sent with every page and API answer (not with WebSocket upgrades, whose headers can't change).
 * - frame-ancestors / X-Frame-Options: no other site can show our pages in a frame (clickjacking on
 *   the counter page or the dashboard). Not on the display screen: it has no buttons, and TV signage
 *   players often show a web page inside a frame.
 * - base-uri / object-src: a pasted <base> or <object> tag can't redirect scripts or load plugins.
 * - nosniff: files are only run as the type we say they are.
 * - HSTS: browsers that have visited once only use https from then on (ignored on local http).
 * Pages also get a strict script rule (contentSecurityPolicy): only <script> tags carrying this response's nonce
 * run, plus what they load. The nonce is put into our page templates before any visitor text (src/html.ts fill),
 * so inline event handlers, javascript: links and scripts injected into the page don't run.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000",
  "Permissions-Policy": "camera=(), microphone=(), payment=(), usb=()",
};

/** The public "Now calling" TV page, the one page other sites may frame. */
const DISPLAY_PAGE = /^\/q\/[a-z0-9-]{1,40}\/display$/;

/** A fresh random nonce for one page response (128 bits, base64). */
export function newNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}

/**
 * The policy for a page: only scripts tagged with `nonce` run ('strict-dynamic' lets them load others, e.g.
 * Turnstile's frame). 'unsafe-inline' and https: are ignored by every current browser when a nonce is
 * present; they only keep very old browsers working.
 */
export function contentSecurityPolicy(nonce: string, path: string): string {
  const frame = DISPLAY_PAGE.test(path) ? "" : "; frame-ancestors 'none'";
  return `script-src 'nonce-${nonce}' 'strict-dynamic' 'unsafe-inline' https:; worker-src 'self'; object-src 'none'; base-uri 'self'${frame}`;
}

/**
 * The same response with SECURITY_HEADERS added (headers already set are kept). `path` is the request's path.
 * With `nonce`, an HTML page gets the strict script policy instead (its <script> tags must carry the nonce).
 */
export function withSecurityHeaders(res: Response, path: string, nonce?: string): Response {
  if (res.status === 101) return res;
  const out = new Response(res.body, res);
  const page = !!nonce && (res.headers.get("Content-Type") ?? "").startsWith("text/html");
  const base = DISPLAY_PAGE.test(path)
    ? { ...SECURITY_HEADERS, "Content-Security-Policy": "base-uri 'self'; object-src 'none'", "X-Frame-Options": undefined }
    : SECURITY_HEADERS;
  const headers = page ? { ...base, "Content-Security-Policy": contentSecurityPolicy(nonce!, path) } : base;
  for (const [k, v] of Object.entries(headers)) if (v !== undefined && !out.headers.has(k)) out.headers.set(k, v);
  return out;
}

/**
 * Whether a signed-in call (a staff or owner action, a dashboard change, the staff live connection) came
 * from one of our own pages. Browsers always send Origin on these, so another site's page that tries
 * to use a visitor's session is refused. No Origin at all means it isn't a browser: allowed, since
 * such a caller only has a session it already holds.
 */
export function sameOrigin(request: Request, allowed: string[]): boolean {
  const o = request.headers.get("Origin");
  if (o === null) return true;
  return allowed.includes(o);
}
