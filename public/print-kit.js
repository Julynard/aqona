// Print kit (backlog D8 part 1; spec docs/superpowers/specs/2026-12-13-print-kit-design.md).
// Ready-to-print files made in the owner's own browser: the four designs, their exact sizes, their words,
// and a small PDF writer (one page holding one JPEG). An ES module with no work at load, so `node --test`
// can import the pure parts; the drawing needs a browser canvas.

/** px = the file's pixels; pt = the PDF page (1 pt = 1/72 in); base = layout units the drawing uses (the mockups' sizes). */
export const DESIGNS = Object.freeze({
  a4: { label: 'A4 poster', px: [2480, 3508], pt: [595.28, 841.89], base: [794, 1123] },
  standee: { label: 'Standee / table tent', px: [1748, 2480], pt: [419.53, 595.28], base: [560, 794] },
  tarp: { label: 'Tarpaulin', px: [2400, 3600], pt: [1728, 2592], base: [800, 1200] },
  sticker: { label: 'Round sticker', px: [1200, 1200], pt: [288, 288], base: [600, 600] },
});

/** Shops (and places set up before kinds existed) get the food words; every other kind the general ones. */
export const groupOfKind = (kind) => (!kind || kind === 'shop' ? 'shop' : 'other');

const STEPS = {
  en: [['Scan', 'Phone camera'], ['Get a number', 'No app, no sign-up'], ['We buzz you', 'Even when locked']],
  fil: [['I-scan', 'Camera ng phone'], ['Kunin ang numero', 'Walang app'], ['Ibu-buzz ka', 'Kahit naka-lock']],
};
const COMMON = {
  en: { scan: 'Scan with your phone camera', foot: 'No app · No sign-up · No phone number' },
  fil: { scan: 'I-scan gamit ang camera ng phone', foot: 'Walang app · Walang sign-up · Walang phone number' },
};
const WORDS = {
  shop: {
    en: { headline: "Order here. We'll buzz your phone.", subtitle: 'Take a number on your phone, then sit down. We buzz you when your order is ready.', sticker: "Scan · We'll buzz you" },
    fil: { headline: 'Order dito. Ibu-buzz namin ang phone mo.', subtitle: 'Kumuha ng numero sa phone mo, tapos umupo lang. Ibu-buzz ka namin pag ready na ang order mo.', sticker: 'I-scan · Ibu-buzz ka namin' },
  },
  other: {
    en: { headline: 'Take a number here', subtitle: "Scan, get your number, and wait anywhere. Your phone buzzes when it's your turn.", sticker: 'Scan for a number' },
    fil: { headline: 'Kumuha ng numero dito', subtitle: 'I-scan, kunin ang numero mo, at maghintay kahit saan. Magbu-buzz ang phone mo pag ikaw na.', sticker: 'Kumuha ng numero' },
  },
};

export function wordsFor(group, lang) {
  const g = group === 'other' ? 'other' : 'shop', l = lang === 'fil' ? 'fil' : 'en';
  return { ...WORDS[g][l], ...COMMON[l], steps: STEPS[l].map((s) => [...s]) };
}

/** The owner's extra line: text only, no control characters, single spaces, at most 50 characters. */
export function cleanExtra(v) {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim().slice(0, 50).trim();
}

/** Greedy word wrap; a word wider than the line is broken by characters. `measure` gives a string's width. */
export function wrapLines(text, maxWidth, measure) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const tryLine = line ? line + ' ' + word : word;
    if (measure(tryLine) <= maxWidth) { line = tryLine; continue; }
    if (line) lines.push(line);
    line = '';
    let rest = word;
    while (measure(rest) > maxWidth && rest.length > 1) {
      let n = rest.length - 1;
      while (n > 1 && measure(rest.slice(0, n)) > maxWidth) n--;
      lines.push(rest.slice(0, n));
      rest = rest.slice(n);
    }
    line = rest;
  }
  if (line) lines.push(line);
  return lines;
}

/** A one-page PDF (1.4) of `ptW` × `ptH` points showing the JPEG full page. */
export function jpegToPdf(jpeg, pxW, pxH, ptW, ptH) {
  const enc = new TextEncoder();
  const content = `q ${ptW} 0 0 ${ptH} 0 0 cm /Im0 Do Q\n`;
  const parts = [], offsets = [];
  let size = 0;
  const add = (p) => { const b = typeof p === 'string' ? enc.encode(p) : p; parts.push(b); size += b.length; };
  const obj = (n, body) => { offsets[n] = size; add(`${n} 0 obj\n`); for (const b of body) add(b); add('\nendobj\n'); };
  add('%PDF-1.4\n');
  add(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // "this file holds binary data" marker
  obj(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  obj(2, ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>']);
  obj(3, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptW} ${ptH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`]);
  obj(4, [`<< /Type /XObject /Subtype /Image /Width ${pxW} /Height ${pxH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, '\nendstream']);
  obj(5, [`<< /Length ${enc.encode(content).length} >>\nstream\n${content}endstream`]);
  const xref = size;
  let x = `xref\n0 6\n0000000000 65535 f \n`;
  for (let n = 1; n <= 5; n++) x += String(offsets[n]).padStart(10, '0') + ' 00000 n \n';
  add(x + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(size);
  let at = 0;
  for (const b of parts) { out.set(b, at); at += b.length; }
  return out;
}

export const fileName = (slug, design, ext) => `aqona-${slug}-${design}.${ext}`;
