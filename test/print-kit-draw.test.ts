// Print kit drawing, checked with a fake canvas: where things land, not how they look.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-expect-error plain browser module, no types
import { DESIGNS, drawDesign, qrInset, wordsFor } from "../public/print-kit.js";

type Op = { op: "rect" | "text"; x: number; y: number; w: number; h: number; fill?: string; s?: string };
/** A canvas stand-in. `k` = average character width per font pixel (system fonts run wider than Inter). */
function fakeCtx(width: number, height: number, k = 0.55) {
  const ops: Op[] = [];
  let t = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  const px = (font: string) => parseFloat(/(\d+(?:\.\d+)?)px/.exec(font)![1]!);
  const ctx = {
    canvas: { width, height }, font: "10px x", fillStyle: "", strokeStyle: "", lineWidth: 1, textAlign: "left", textBaseline: "top", imageSmoothingEnabled: true,
    save() { stack.push(t); }, restore() { t = stack.pop()!; }, setTransform(a: number, _b: number, _c: number, d: number, e: number, f: number) { t = [a, 0, 0, d, e, f]; },
    fillRect(x: number, y: number, w: number, h: number) { ops.push({ op: "rect", x: x * t[0]! + t[4]!, y: y * t[3]! + t[5]!, w: w * t[0]!, h: h * t[3]!, fill: String(this.fillStyle) }); },
    fillText(s: string, x: number, y: number) {
      const size = px(this.font), w = s.length * size * k, left = this.textAlign === "center" ? x - w / 2 : x;
      ops.push({ op: "text", s, x: left * t[0]! + t[4]!, y: y * t[3]! + t[5]!, w: w * t[0]!, h: size * t[3]! });
    },
    measureText(s: string) { return { width: s.length * px(this.font) * k }; },
    beginPath() {}, moveTo() {}, arcTo() {}, closePath() {}, fill() {}, stroke() {}, arc() {}, setLineDash() {}, drawImage() {},
  };
  return { ctx, ops };
}
const QR = (n: number) => ({ n, dark: (r: number, c: number) => (r * 7 + c * 3) % 5 < 2 });
const data = (over: Record<string, unknown> = {}) => ({
  name: "Barangay San Jose Hall Satellite Office Annex", words: wordsFor("other", "fil"), extra: "Para sa Barangay Clearance, Cedula at Iba Pa",
  accent: "#0B6FB8", qr: QR(41), logo: null, join: "https://aqona.tagoonjulynard.workers.dev/q/barangay-san-jose-hall-satellite",
  wifi: { qr: QR(29), title: "Libreng Wi-Fi", note: "Walang data? I-scan muna ang maliit na code para maka-online, tapos ang malaki.", line1: "Network: BrgySanJose-Guest-Network-Long-Name", line2: "Password: " + "p".repeat(63) },
  ...over,
});

for (const k of [0.55, 0.75]) {
  test(`A4 with Wi-Fi, a long name and extra line: the QR block ends above the Wi-Fi box (font width ${k})`, () => {
    const { ctx } = fakeCtx(794, 1123, k);
    const L = drawDesign(ctx, "a4", data(), 1);
    assert.ok(L.wifi, "Wi-Fi box drawn");
    assert.ok(L.qrBottom <= L.wifi.y, `QR block bottom ${L.qrBottom} > Wi-Fi top ${L.wifi.y}`);
    assert.ok(L.qr.side >= 120, `QR side ${L.qr.side}`);
  });
  for (const design of ["a4", "standee", "tarp", "sticker"]) {
    for (const group of ["other", "park"]) test(`${design}, ${group} words: every line of text stays on the page (font width ${k})`, () => {
      const [W, H] = DESIGNS[design].base;
      const { ctx, ops } = fakeCtx(W, H, k);
      drawDesign(ctx, design, data({ words: wordsFor(group, "fil") }), 1);
      for (const o of ops.filter((x) => x.op === "text")) assert.ok(o.x >= -0.5 && o.x + o.w <= W + 0.5 && o.y >= 0 && o.y + o.h <= H, `${JSON.stringify(o.s)} at ${o.x.toFixed(1)}..${(o.x + o.w).toFixed(1)}`);
    });
  }
}

test("the whole file is painted white first (no dark line at the bottom)", () => {
  for (const design of ["a4", "standee", "tarp", "sticker"]) {
    const D = DESIGNS[design];
    const { ctx, ops } = fakeCtx(D.px[0], D.px[1]);
    drawDesign(ctx, design, data({ wifi: null }), D.px[0] / D.base[0]);
    const first = ops[0]!;
    assert.deepEqual([first.x, first.y, first.w, first.h, first.fill], [0, 0, D.px[0], D.px[1], "#FFFFFF"], design);
  }
});

test("in the files, every QR square sits on whole pixels", () => {
  const D = DESIGNS.a4;
  const { ctx, ops } = fakeCtx(D.px[0], D.px[1]);
  drawDesign(ctx, "a4", data({ wifi: null }), D.px[0] / D.base[0]);
  const mods = ops.filter((o) => o.op === "rect" && o.fill === "#0A2A4A" && o.w === o.h && o.w < 60);
  assert.ok(mods.length > 100);
  for (const m of mods) assert.ok(Number.isInteger(m.x) && Number.isInteger(m.y) && Number.isInteger(m.w), `${m.x},${m.y}`);
});

test("the white quiet zone is at least 4 modules, even for a short address (small QR)", () => {
  for (const n of [21, 25, 33, 41, 57]) for (const inner of [200, 344, 420]) {
    const q = qrInset(inner, n);
    assert.ok((inner - q) / 2 >= (4 * q) / n - 1e-9 && (inner - q) / 2 >= 0.12 * q - 1e-9, `n=${n} inner=${inner}`);
  }
});

test("download and print buttons start disabled until the page is ready", () => {
  const page = readFileSync(import.meta.dirname + "/../src/pages/poster.html", "utf8");
  const buttons = [...page.matchAll(/<button[^>]*data-click="(download|print)"[^>]*>/g)].map((m) => m[0]);
  assert.equal(buttons.length, 9);
  for (const b of buttons) assert.match(b, /\sdisabled[\s>]/, b);
});
