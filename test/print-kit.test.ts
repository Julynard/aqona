import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module, no types
import { DESIGNS, cleanExtra, fileName, groupOfKind, jpegToPdf, wordsFor, wrapLines } from "../public/print-kit.js";

test("the four designs have their exact print sizes and stay under the iPhone canvas limit", () => {
  assert.deepEqual(Object.keys(DESIGNS), ["a4", "standee", "tarp", "sticker"]);
  const want: Record<string, [number[], number[]]> = {
    a4: [[2480, 3508], [595.28, 841.89]], standee: [[1748, 2480], [419.53, 595.28]],
    tarp: [[2400, 3600], [1728, 2592]], sticker: [[1200, 1200], [288, 288]],
  };
  for (const [k, [px, pt]] of Object.entries(want)) {
    const d = DESIGNS[k];
    assert.deepEqual(d.px, px, k); assert.deepEqual(d.pt, pt, k);
    assert.ok(d.px[0] * d.px[1] < 9_000_000, k);
    assert.ok(Math.abs(d.px[0] / d.px[1] - d.pt[0] / d.pt[1]) / (d.pt[0] / d.pt[1]) < 0.005, k);
    assert.ok(Math.abs(d.base[0] / d.base[1] - d.px[0] / d.px[1]) < 0.01, k + " layout ratio");
  }
});

test("shop words for shops and older places; everything else gets the general words", () => {
  for (const k of ["shop", null, undefined, ""]) assert.equal(groupOfKind(k), "shop", String(k));
  for (const k of ["clinic", "government", "office", "event", "other"]) assert.equal(groupOfKind(k), "other", k);
});

test("words, in English and Taglish", () => {
  assert.equal(wordsFor("shop", "en").headline, "Order here. We'll buzz your phone.");
  assert.equal(wordsFor("shop", "fil").headline, "Order dito. Ibu-buzz namin ang phone mo.");
  assert.equal(wordsFor("other", "en").headline, "Take a number here");
  assert.equal(wordsFor("other", "fil").headline, "Kumuha ng numero dito");
  assert.equal(wordsFor("other", "en").sticker, "Scan for a number");
  assert.equal(wordsFor("shop", "fil").sticker, "I-scan · Ibu-buzz ka namin");
  assert.equal(wordsFor("other", "fil").scan, "I-scan gamit ang camera ng phone");
  assert.equal(wordsFor("park", "en").steps[1]![0], "Pick a stall");
  assert.equal(wordsFor("shop", "en").foot, "No app · No sign-up · No phone number");
  for (const g of ["shop", "other", "park"]) for (const l of ["en", "fil"]) {
    const w = wordsFor(g, l);
    assert.equal(w.steps.length, 3);
    for (const v of [w.headline, w.subtitle, w.sticker, w.scan, w.foot, ...w.steps.flat()]) assert.ok(typeof v === "string" && v.trim(), `${g}/${l}`);
  }
});

test("the extra line is plain text, tidied, up to 50 characters", () => {
  assert.equal(cleanExtra("  Para\u0000 sa   Cedula "), "Para sa Cedula");
  assert.equal(cleanExtra("x".repeat(60)).length, 50);
  assert.equal(cleanExtra(5), "");
  assert.equal(cleanExtra("<b>x</b>"), "<b>x</b>");
});

test("text wraps by words, and a word too long for the line is broken", () => {
  assert.deepEqual(wrapLines("aa bb cc", 5, (s: string) => s.length), ["aa bb", "cc"]);
  const lines = wrapLines("y".repeat(50), 20, (s: string) => s.length);
  assert.ok(lines.length >= 3 && lines.every((l: string) => l.length <= 20) && lines.join("") === "y".repeat(50));
  assert.deepEqual(wrapLines("", 10, (s: string) => s.length), []);
});

test("the PDF: one page at the exact size, holding the picture, with a correct index", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  const pdf: Uint8Array = jpegToPdf(jpeg, 2480, 3508, 595.28, 841.89);
  const text = new TextDecoder("latin1").decode(pdf);
  assert.ok(text.startsWith("%PDF-1.4"));
  assert.ok(text.endsWith("%%EOF\n"));
  for (const s of ["/MediaBox [0 0 595.28 841.89]", "/Width 2480", "/Height 3508", "/Length 7", "/DCTDecode", "/DeviceRGB"]) assert.ok(text.includes(s), s);
  const xref = text.lastIndexOf("\nxref\n") + 1;
  assert.equal(Number(text.match(/startxref\n(\d+)\n%%EOF/)![1]), xref);
  const entries = text.slice(xref).split("\n").slice(3).filter((l) => / n $/.test(l));
  assert.ok(entries.length >= 5);
  entries.forEach((e, i) => assert.ok(text.startsWith(`${i + 1} 0 obj`, Number(e.slice(0, 10))), `object ${i + 1}`));
  // The picture's bytes are inside, unchanged.
  const at = text.indexOf("stream\n") + 7;
  assert.deepEqual([...pdf.slice(at, at + 7)], [...jpeg]);
});

test("file names", () => {
  assert.equal(fileName("brgy-san-jose", "a4", "pdf"), "aqona-brgy-san-jose-a4.pdf");
  assert.equal(fileName("x", "sticker", "png"), "aqona-x-sticker.png");
});

test("Wi-Fi box words in both languages", async () => {
  // @ts-expect-error plain browser module, no types
  const { wifiWords } = await import("../public/print-kit.js");
  for (const l of ["en", "fil"]) for (const v of Object.values(wifiWords(l))) assert.ok(typeof v === "string" && v.trim());
  assert.equal(wifiWords("en").open, "Open network, no password");
});

test("each PDF stream's /Length is exactly its data, with a line break before endstream", () => {
  const text = new TextDecoder("latin1").decode(jpegToPdf(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), 10, 10, 10, 10));
  for (const m of text.matchAll(/\/Length (\d+)[^]*?stream\n/g)) {
    const start = m.index! + m[0].length, len = Number(m[1]);
    assert.equal(text.slice(start + len, start + len + 10), "\nendstream", `stream at ${start}`);
  }
});
