import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const DIR = import.meta.dirname + "/../public/";

// Android Chrome draws no SVG in notifications (the icon showed blank), so the alert uses PNGs.
const png = (name: string) => {
  const b = readFileSync(DIR + name);
  assert.equal(b.subarray(1, 4).toString(), "PNG", name);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), colorType: b[25] };
};

test("the lock-screen alert uses PNG pictures, not SVG", () => {
  const sw = readFileSync(DIR + "sw.js", "utf8");
  assert.match(sw, /icon: '\/icon-192\.png'/);
  assert.match(sw, /badge: '\/badge\.png'/);
  assert.doesNotMatch(sw, /\.svg/);
});

test("the badge has a clear background and the icon is 192px", () => {
  assert.deepEqual(png("badge.png"), { width: 96, height: 96, colorType: 6 }); // 6 = RGBA
  const icon = png("icon-192.png");
  assert.equal(icon.width, 192);
  assert.equal(icon.height, 192);
});

test("both pictures are served as static files", () => {
  const h = readFileSync(DIR + "_headers", "utf8");
  for (const f of ["/badge.png", "/icon-192.png"]) assert.match(h, new RegExp("^" + f.replace(".", "\\.") + "$", "m"), f);
});
