import { test } from "node:test";
import assert from "node:assert/strict";
import { SECURITY_HEADERS, sameOrigin, withSecurityHeaders } from "../src/security.ts";

test("every security header is added to a response", async () => {
  const res = withSecurityHeaders(new Response("hi", { status: 201, headers: { "Content-Type": "text/plain" } }), "/");
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) assert.equal(res.headers.get(k), v, k);
  assert.equal(res.status, 201);
  assert.equal(res.headers.get("Content-Type"), "text/plain");
  assert.equal(await res.text(), "hi");
});

test("pages can't be framed by another site", () => {
  for (const path of ["/", "/app", "/q/anas-milk-tea/staff", "/q/anas-milk-tea/qr", "/q/anas-milk-tea", "/q/x/display/extra"]) {
    const res = withSecurityHeaders(new Response(""), path);
    assert.match(res.headers.get("Content-Security-Policy") ?? "", /frame-ancestors 'none'/, path);
    assert.equal(res.headers.get("X-Frame-Options"), "DENY", path);
  }
});

test("the display screen can be framed (TV signage players), with the other headers kept", () => {
  const res = withSecurityHeaders(new Response(""), "/q/anas-milk-tea/display");
  assert.doesNotMatch(res.headers.get("Content-Security-Policy") ?? "", /frame-ancestors/);
  assert.match(res.headers.get("Content-Security-Policy") ?? "", /object-src 'none'/);
  assert.equal(res.headers.get("X-Frame-Options"), null);
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
});

test("a header the route already set is kept", () => {
  const res = withSecurityHeaders(new Response("", { headers: { "Referrer-Policy": "no-referrer" } }), "/");
  assert.equal(res.headers.get("Referrer-Policy"), "no-referrer");
});

test("redirects keep their Location and every Set-Cookie", () => {
  const h = new Headers({ Location: "/app" });
  h.append("Set-Cookie", "a=1; Path=/");
  h.append("Set-Cookie", "b=2; Path=/");
  const res = withSecurityHeaders(new Response(null, { status: 302, headers: h }), "/login");
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("Location"), "/app");
  assert.deepEqual(res.headers.getSetCookie(), ["a=1; Path=/", "b=2; Path=/"]);
});

const req = (origin?: string) => new Request("https://aqona.example/q/x/api/buzz/abc", { method: "POST", headers: origin === undefined ? {} : { Origin: origin } });
const ours = ["https://aqona.example"];

test("calls from our own pages pass the origin check", () => {
  assert.equal(sameOrigin(req("https://aqona.example"), ours), true);
});

test("calls from another site's page are refused", () => {
  assert.equal(sameOrigin(req("https://evil.example"), ours), false);
  assert.equal(sameOrigin(req("https://aqona.example.evil.example"), ours), false);
  assert.equal(sameOrigin(req("http://aqona.example"), ours), false);
  assert.equal(sameOrigin(req("null"), ours), false); // sandboxed frames and file pages
});

test("callers that send no Origin (not a browser) pass", () => {
  assert.equal(sameOrigin(req(), ours), true);
});
