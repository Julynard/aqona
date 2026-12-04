import { test } from "node:test";
import assert from "node:assert/strict";
import { PROMO_KEY, PROMO_MAX_BYTES, PROMO_THUMB_MAX_BYTES, pausedText, publicPromos } from "../src/promos.ts";
import type { Photo } from "../src/photo-list.ts";

const photo = (n: number): Photo => ({
  id: "p" + n, key: `promo/ws/${String(n).repeat(24)}.webp`, thumbKey: `promo/ws/${String(n + 1).repeat(24)}.webp`, width: 1200, height: 1312,
});
const three = [photo(1), photo(3), photo(5)];

test("customers see only the plan's number of promos, first ones first", () => {
  const one = publicPromos(three, 1);
  assert.equal(one.length, 1);
  assert.equal(one[0]!.url, "/" + three[0]!.key);
  const all = publicPromos(three, 3);
  assert.equal(all.length, 3);
  assert.equal(all[2]!.thumbUrl, "/" + three[2]!.thumbKey);
  assert.deepEqual(Object.keys(all[0]!).sort(), ["height", "thumbUrl", "url", "width"]);
  assert.deepEqual(publicPromos(three, 0), []);
});

test("the paused line names how many and the plan's limit", () => {
  assert.equal(pausedText(2, "free", 1), "2 promos are paused. Free shows up to 1.");
  assert.equal(pausedText(1, "free", 1), "1 promo is paused. Free shows up to 1.");
  assert.equal(pausedText(0, "free", 1), "");
  assert.equal(pausedText(-1, "pro", 3), "");
});

test("promo files: own keys and size caps", () => {
  assert.match(three[0]!.key, PROMO_KEY);
  assert.doesNotMatch("menu/ws/111111111111111111111111.webp", PROMO_KEY);
  assert.equal(PROMO_MAX_BYTES, 700 * 1024);
  assert.equal(PROMO_THUMB_MAX_BYTES, 100 * 1024);
});
