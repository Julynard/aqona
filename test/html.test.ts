import { test } from "node:test";
import assert from "node:assert/strict";
import { fill, withPageNonce } from "../src/html.ts";

test("the page's own script tags get this request's nonce; text a visitor typed never does", () => {
  const page = '<script nonce="__NONCE__">const n = __NAME__;</script><p>__SHOP__</p>';
  const out = withPageNonce("abc123", () => fill(page, { NAME: '"<script nonce=\\"__NONCE__\\">"', SHOP: "__NONCE__" }));
  assert.equal(out, '<script nonce="abc123">const n = "<script nonce=\\"__NONCE__\\">";</script><p>__NONCE__</p>');
  // Outside a request there is no nonce: the placeholder stays, so the script is refused rather than allowed.
  assert.equal(fill(page, { NAME: "1", SHOP: "x" }), '<script nonce="__NONCE__">const n = 1;</script><p>x</p>');
});
