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
  // A food park's QR (backlog C2) opens a list of stalls, each with its own line.
  park: {
    en: { headline: "Order at a stall. We'll buzz your phone.", subtitle: 'Scan, pick your stall and take a number, then sit down. We buzz you when your order is ready.', sticker: 'Scan · Pick a stall' },
    fil: { headline: 'Order sa stall. Ibu-buzz namin ang phone mo.', subtitle: 'I-scan, piliin ang stall at kumuha ng numero, tapos umupo lang. Ibu-buzz ka namin pag ready na ang order mo.', sticker: 'I-scan · Pumili ng stall' },
  },
};
const PARK_STEP = { en: ['Pick a stall', 'Then get a number'], fil: ['Pumili ng stall', 'Tapos kumuha ng numero'] };

export function wordsFor(group, lang) {
  const g = group === 'other' || group === 'park' ? group : 'shop', l = lang === 'fil' ? 'fil' : 'en';
  return { ...WORDS[g][l], ...COMMON[l], steps: STEPS[l].map((s, i) => [...(g === 'park' && i === 1 ? PARK_STEP[l] : s)]) };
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
  const content = `q ${ptW} 0 0 ${ptH} 0 0 cm /Im0 Do Q`;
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
  obj(5, [`<< /Length ${enc.encode(content).length} >>\nstream\n${content}\nendstream`]);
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

/** The A4 poster's free Wi-Fi box (only when the owner set Wi-Fi with a password that never changes). */
export function wifiWords(lang) {
  return lang === 'fil'
    ? { title: 'Libreng Wi-Fi', note: 'Walang data? I-scan muna ang maliit na code para maka-online, tapos ang malaki.', network: 'Network:', password: 'Password:', open: 'Bukas na network, walang password' }
    : { title: 'Free Wi-Fi', note: 'No mobile data? Scan this small code first to get online, then scan the big one.', network: 'Network:', password: 'Password:', open: 'Open network, no password' };
}

// ---------- drawing (browser only) ----------
const INK = '#0A2A4A', SOFT = '#33506E', PAPER = '#CFE4F5', AQO = '#0B6FB8';
const FONTS = { anton: 'Anton, Impact, sans-serif', inter: 'Inter, system-ui, sans-serif', sg: "'Space Grotesk', Inter, sans-serif" };

/** Draws a QR (n × n modules, dark(r, c)) as crisp squares filling a `side`-unit square at (x, y). */
function drawQr(ctx, qr, x, y, side, s) {
  // Files: whole-pixel squares (crisp print). Small previews: exact fractions, or rounding would shrink the code.
  const px = Math.round(side * s), whole = px / qr.n >= 4, m = whole ? Math.floor(px / qr.n) : px / qr.n, off = whole ? Math.floor((px - m * qr.n) / 2) : (px - m * qr.n) / 2;
  const X = Math.round(x * s) + off, Y = Math.round(y * s) + off;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(Math.round(x * s), Math.round(y * s), px, px);
  ctx.fillStyle = INK;
  for (let r = 0; r < qr.n; r++) for (let c = 0; c < qr.n; c++) if (qr.dark(r, c)) ctx.fillRect(X + c * m, Y + r * m, m, m);
  ctx.restore();
}

function rrect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

/**
 * Centred text block at `y` (top), wrapped to `maxW`; shrinks the size (down to `min`) until it fits in `maxLines`.
 * Returns the height used. `dry` measures without drawing.
 */
function textBlock(ctx, text, o, dry = false) {
  if (!text) return 0;
  const t = o.upper ? text.toUpperCase() : text;
  let size = o.size, lines;
  for (;;) {
    ctx.font = `${o.weight || 400} ${size}px ${o.family}`;
    lines = wrapLines(t, o.maxW, (q) => ctx.measureText(q).width);
    if (lines.length <= (o.maxLines || 99) || size <= (o.min || size)) break;
    size = Math.max(o.min || size, size - 2);
  }
  if (o.maxLines && lines.length > o.maxLines) lines = lines.slice(0, o.maxLines);
  const lh = size * (o.lh || 1.2);
  if (!dry) {
    ctx.fillStyle = o.color || INK; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    lines.forEach((l, i) => ctx.fillText(l, o.x, o.y + i * lh + (lh - size) / 2));
  }
  return lines.length * lh;
}

/** The extra line as a rounded pill. Returns its height. */
function pill(ctx, text, o, dry = false) {
  if (!text) return 0;
  ctx.font = `${o.weight || 700} ${o.size}px ${FONTS.inter}`;
  const padX = o.size, padY = o.size / 2;
  const inner = textBlock(ctx, text, { ...o, family: FONTS.inter, weight: o.weight || 700, maxW: o.maxW - 2 * padX, maxLines: o.lines || 2, lh: 1.2, y: 0 }, true);
  const lines = Math.round(inner / (o.size * 1.2)) || 1;
  const w = lines > 1 ? o.maxW : Math.min(o.maxW, ctx.measureText(text).width + 2 * padX), h = inner + 2 * padY;
  if (!dry) {
    ctx.fillStyle = o.bg; rrect(ctx, o.x - w / 2, o.y, w, h, h / 2); ctx.fill();
    textBlock(ctx, text, { ...o, family: FONTS.inter, weight: o.weight || 700, maxW: o.maxW - 2 * padX, maxLines: o.lines || 2, lh: 1.2, y: o.y + padY, color: o.color });
  }
  return h;
}

/** Place name, with the Pro/Max logo to its left when there is one. Returns the height used. */
function nameRow(ctx, d, o, dry = false) {
  ctx.font = `700 ${o.size}px ${FONTS.sg}`;
  const logo = d.logo && d.logo.naturalWidth ? d.logo : null;
  const lw = logo ? o.size * 1.8 : 0, gap = logo ? o.size * 0.5 : 0;
  let size = o.size, lines;
  for (;;) { // shrink a long name to fit its lines (down to 60%)
    ctx.font = `700 ${size}px ${FONTS.sg}`;
    lines = wrapLines(d.name, o.maxW - lw - gap, (q) => ctx.measureText(q).width);
    if (lines.length <= o.lines || size <= o.size * 0.6) break;
    size -= 1;
  }
  lines = lines.slice(0, o.lines);
  const textW = Math.max(...lines.map((l) => ctx.measureText(l).width), 0);
  const lh = size * 1.2, h = Math.max(lh * lines.length, lw);
  if (dry) return h;
  const left = o.x - (lw + gap + textW) / 2;
  if (logo) {
    const r = Math.min(lw / logo.naturalWidth, lw / logo.naturalHeight);
    const w = logo.naturalWidth * r, hh = logo.naturalHeight * r;
    ctx.drawImage(logo, left + (lw - w) / 2, o.y + (h - hh) / 2, w, hh);
  }
  // With a logo the lines sit beside it, left-aligned; without one each line is centred.
  ctx.fillStyle = o.color || INK; ctx.textAlign = logo ? 'left' : 'center'; ctx.textBaseline = 'top';
  lines.forEach((l, i) => ctx.fillText(l, logo ? left + lw + gap : o.x, o.y + (h - lh * lines.length) / 2 + i * lh + (lh - size) / 2));
  return h;
}

/** "aqona · Ako na!" centred with its top at y. */
function wordmark(ctx, x, y, size, o = {}) {
  const tag = o.tag === false ? '' : ' · Ako na!';
  ctx.textBaseline = 'top';
  ctx.font = `700 ${size}px ${FONTS.sg}`;
  const a = ctx.measureText('aqo').width, n = ctx.measureText('na').width;
  ctx.font = `500 ${size * 0.72}px ${FONTS.inter}`;
  const t = tag ? ctx.measureText(tag).width : 0;
  let left = x - (a + n + t) / 2;
  ctx.textAlign = 'left';
  ctx.font = `700 ${size}px ${FONTS.sg}`;
  ctx.fillStyle = o.white ? '#FFFFFF' : AQO; ctx.fillText('aqo', left, y); left += a;
  ctx.fillStyle = o.white ? '#FFFFFF' : INK; ctx.fillText('na', left, y); left += n;
  if (tag) { ctx.font = `500 ${size * 0.72}px ${FONTS.inter}`; ctx.fillStyle = o.white ? '#FFFFFF' : SOFT; ctx.fillText(tag, left, y + size * 0.22); }
  return size * 1.2;
}

/** The QR's side inside a white square of side `inner`: the quiet zone each side is at least 12% and at least 4 modules. */
export const qrInset = (inner, n) => inner / (1 + 2 * Math.max(0.12, 4 / n));

/** QR in an accent frame (frame side `side`, border `border`). */
function qrFrame(ctx, d, x, y, side, border) {
  if (border) { ctx.fillStyle = d.accent; rrect(ctx, x, y, side, side, side / 12); ctx.fill(); }
  ctx.fillStyle = '#FFFFFF'; rrect(ctx, x + border, y + border, side - 2 * border, side - 2 * border, Math.max(4, side / 12 - border)); ctx.fill();
  const inner = side - 2 * border, q = qrInset(inner, d.qr.n);
  drawQr(ctx, d.qr, x + border + (inner - q) / 2, y + border + (inner - q) / 2, q, ctx.__s);
}

const LAYOUT = {
  a4: { pad: 56, name: 28, head: 76, headMin: 46, headW: 660, extra: 26, sub: 21, qrMax: 440, qrMin: 220, border: 8, scan: 22, url: 15, foot: 15, wm: 22, gap: 18 },
  standee: { pad: 44, top: 14, name: 22, head: 54, headMin: 34, headW: 480, extra: 20, qrMax: 300, qrMin: 180, border: 7, scan: 18, url: 12, foot: 13, wm: 18, gap: 16 },
  tarp: { pad: 52, name: 38, head: 100, headMin: 60, headW: 696, extra: 32, qrMax: 440, qrMin: 260, border: 0, scan: 28, foot: 22, wm: 30, gap: 22, dark: true },
};

/**
 * Draws one design on `ctx` (canvas already sized). `d`: { name, words, extra, accent, qr: {n, dark}, logo, wifi: {qr, title, note, line1, line2}|null, join }.
 * `scale` = canvas pixels per layout unit (DESIGNS[design].base). Returns where the QR and the Wi-Fi box went (layout units).
 */
export function drawDesign(ctx, design, d, scale) {
  const [W, H] = DESIGNS[design].base;
  ctx.save();
  // The whole canvas white first: the layout fills W × H units, which can fall a pixel short of the canvas.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.__s = scale;
  const layout = design === 'sticker' ? drawSticker(ctx, d, W) : drawSheet(ctx, design, d, W, H);
  ctx.restore();
  return layout;
}

// Tighter and tighter versions of a sheet, tried in order until the QR gets at least its minimum size.
const SQUEEZE = [
  { head: 3, name: 2, extra: 2, sub: 3, gap: 1 },
  { head: 2, name: 2, extra: 2, sub: 2, gap: 0.8 },
  { head: 2, name: 1, extra: 2, sub: 0, gap: 0.7 },
  { head: 2, name: 1, extra: 1, sub: 0, gap: 0.6, compact: true },
];

function drawSheet(ctx, design, d, W, H) {
  const L = LAYOUT[design];
  let plan = null;
  for (const q of SQUEEZE) { plan = sheetPlan(ctx, design, d, W, H, q); if (plan.side >= L.qrMin) break; }
  return sheetDraw(ctx, design, d, W, H, plan);
}

/** Measures a sheet at one squeeze level: the top block's bottom, the bottom block's top, and the QR side that fits between. */
function sheetPlan(ctx, design, d, W, H, q) {
  const L = LAYOUT[design], cx = W / 2, gap = L.gap * q.gap;
  let y = L.pad + (L.top || 0);
  y += nameRow(ctx, d, { x: cx, y, size: L.name, maxW: W - 2 * L.pad, lines: q.name }, true) + gap;
  y += textBlock(ctx, d.words.headline, headOpts(L, cx, y, q), true) + gap;
  if (d.extra) y += pill(ctx, d.extra, pillOpts(L, W, cx, y, q, !!L.dark), true) + gap;
  if (design === 'a4' && q.sub) y += textBlock(ctx, d.words.subtitle, subOpts(L, cx, y, q), true) + gap;
  let b = H - L.pad - L.wm * 1.2 - 6 - L.foot * 1.3;
  const steps = design === 'a4' ? (q.compact ? 84 : 100) : 0;
  if (steps) b -= gap + steps;
  const wifiH = design === 'a4' && d.wifi ? (q.compact ? 128 : 150) : 0;
  if (wifiH) b -= gap + wifiH;
  const room = b - gap - y;
  const below = L.dark ? 2 * 22 + 12 + L.scan * 1.3 : 12 + L.scan * 1.3 + 4 + L.url * 2.6;
  // Never bigger than the room (so nothing overlaps); the tarp's white panel adds its padding around the QR.
  const side = Math.max(0, Math.min(L.qrMax, room - below));
  return { q, gap, top: y, bottom: b, room, side, steps, wifiH };
}

const headOpts = (L, cx, y, q) => ({ x: cx, y, size: L.head, min: L.headMin, maxLines: q.head, maxW: L.headW, family: FONTS.anton, upper: true, lh: 1.02 });
const subOpts = (L, cx, y, q) => ({ x: cx, y, size: L.sub, min: 15, maxW: 600, maxLines: q.sub, family: FONTS.inter, lh: 1.4, color: SOFT });
const pillOpts = (L, W, cx, y, q, dark) => ({ x: cx, y, size: L.extra, min: Math.round(L.extra * 0.65), lines: q.extra, maxW: W - 2 * L.pad, bg: dark ? '#FFFFFF' : PAPER, color: INK });

function sheetDraw(ctx, design, d, W, H, p) {
  const L = LAYOUT[design], cx = W / 2, dark = !!L.dark, fg = dark ? '#FFFFFF' : INK, soft = dark ? '#FFFFFF' : SOFT, gap = p.gap;
  if (dark) { ctx.fillStyle = d.accent; ctx.fillRect(0, 0, W, H); }
  if (L.top) { ctx.fillStyle = d.accent; ctx.fillRect(0, 0, W, L.top); }
  // Top: name, headline, extra line, subtitle (A4 only).
  let y = L.pad + (L.top || 0);
  y += nameRow(ctx, d, { x: cx, y, size: L.name, maxW: W - 2 * L.pad, lines: p.q.name, color: fg }) + gap;
  y += textBlock(ctx, d.words.headline, { ...headOpts(L, cx, y, p.q), color: fg }) + gap;
  if (d.extra) y += pill(ctx, d.extra, pillOpts(L, W, cx, y, p.q, dark)) + gap;
  if (design === 'a4' && p.q.sub) y += textBlock(ctx, d.words.subtitle, subOpts(L, cx, y, p.q)) + gap;
  // Bottom, upwards: wordmark, footer, steps (A4), Wi-Fi (A4).
  let b = H - L.pad;
  b -= L.wm * 1.2; wordmark(ctx, cx, b, L.wm, { white: dark });
  b -= 6 + L.foot * 1.3;
  textBlock(ctx, d.words.foot, { x: cx, y: b, size: L.foot, min: 10, maxLines: 1, maxW: W - 2 * L.pad, family: FONTS.inter, weight: dark ? 600 : 400, lh: 1.3, color: soft });
  if (p.steps) {
    b -= gap + p.steps;
    const colW = (W - 2 * 64 - 32) / 3, r = p.q.compact ? 16 : 20;
    d.words.steps.forEach(([t, s], i) => {
      const x = 64 + i * (colW + 16) + colW / 2;
      ctx.fillStyle = d.accent; ctx.beginPath(); ctx.arc(x, b + r, r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#FFFFFF'; ctx.font = `700 ${r - 1}px ${FONTS.sg}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(i + 1), x, b + r + 1);
      textBlock(ctx, t, { x, y: b + 2 * r + 8, size: 18, weight: 700, maxW: colW, maxLines: 1, min: 11, family: FONTS.inter });
      textBlock(ctx, s, { x, y: b + 2 * r + 34, size: 15, maxW: colW, maxLines: 1, min: 10, family: FONTS.inter, color: SOFT });
    });
  }
  let wifi = null;
  if (p.wifiH) { b -= gap + p.wifiH; wifi = { y: b, h: p.wifiH }; drawWifi(ctx, d, b, W, p.wifiH); }
  // Middle: the QR, as big as fits, then "Scan with your phone camera" and the address.
  const room = b - gap - y, side = p.side;
  let qrBox, qrBottom;
  if (dark) {
    const pad = 22, pw = side + 2 * pad, ph = side + 2 * pad + 12 + L.scan * 1.3, py = y + Math.max(0, (room - ph) / 2);
    ctx.fillStyle = '#FFFFFF'; rrect(ctx, cx - pw / 2, py, pw, ph, 36); ctx.fill();
    qrFrame(ctx, d, cx - side / 2, py + pad, side, 0);
    textBlock(ctx, d.words.scan, { x: cx, y: py + pad + side + 12, size: L.scan, weight: 800, maxW: pw - 20, maxLines: 1, min: 12, family: FONTS.inter });
    qrBox = { x: cx - side / 2, y: py + pad, side }; qrBottom = py + ph;
  } else {
    const below = 12 + L.scan * 1.3 + 4 + L.url * 2.6, top = y + Math.max(0, (room - side - below) / 2);
    qrFrame(ctx, d, cx - side / 2, top, side, L.border);
    let t = top + side + 12;
    t += textBlock(ctx, d.words.scan, { x: cx, y: t, size: L.scan, weight: 700, maxW: W - 2 * L.pad, maxLines: 1, min: 11, family: FONTS.inter }) + 4;
    t += textBlock(ctx, d.join.replace(/^https?:\/\//, ''), { x: cx, y: t, size: L.url, maxW: W - 2 * L.pad, maxLines: 2, min: 9, family: FONTS.inter, color: SOFT });
    qrBox = { x: cx - side / 2, y: top, side }; qrBottom = t;
  }
  return { qr: qrBox, qrBottom, wifi };
}

/** Left-aligned single line that shrinks (down to `min`) to fit `maxW`, then ends in "…" if it still doesn't. */
function fitLine(ctx, text, x, y, maxW, size, weight, min, color) {
  let s = size;
  for (;;) { ctx.font = `${weight} ${s}px ${FONTS.inter}`; if (ctx.measureText(text).width <= maxW || s <= min) break; s -= 0.5; }
  let t = text;
  while (t.length > 1 && ctx.measureText(t).width > maxW) t = t.slice(0, -2) + '…';
  ctx.fillStyle = color; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(t, x, y);
}

/** A4's free Wi-Fi box with its top at `y`, `h` tall. */
function drawWifi(ctx, d, y, W, h) {
  const x = 64, w = W - 128, qs = h - 32, tx = x + 16 + qs + 22, tw = x + w - 16 - tx;
  ctx.save(); ctx.setLineDash([8, 6]); ctx.strokeStyle = '#9AA6B2'; ctx.lineWidth = 2; rrect(ctx, x, y, w, h, 16); ctx.stroke(); ctx.restore();
  drawQr(ctx, d.wifi.qr, x + 16, y + 16, qs, ctx.__s);
  const k = h / 150;
  fitLine(ctx, d.wifi.title, tx, y + 18 * k, tw, 20, 700, 12, INK);
  ctx.font = `400 ${14 * k}px ${FONTS.inter}`; ctx.fillStyle = SOFT; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  wrapLines(d.wifi.note, tw, (q) => ctx.measureText(q).width).slice(0, 2).forEach((l, i) => ctx.fillText(l, tx, y + (46 + i * 19) * k));
  fitLine(ctx, d.wifi.line1, tx, y + 92 * k, tw, 15, 600, 8, INK);
  if (d.wifi.line2) fitLine(ctx, d.wifi.line2, tx, y + 114 * k, tw, 15, 600, 8, INK);
}

function drawSticker(ctx, d, W) {
  const cx = W / 2, r = W / 2 - 4;
  ctx.fillStyle = d.accent; ctx.beginPath(); ctx.arc(cx, cx, r, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(cx, cx, r - 18, 0, Math.PI * 2); ctx.fill();
  const head = { x: cx, size: 40, min: 26, maxLines: 2, maxW: 400, family: FONTS.anton, upper: true, lh: 1.05 };
  const nm = { x: cx, size: 20, min: 13, maxLines: 1, maxW: 340, family: FONTS.sg, weight: 700 };
  const hH = textBlock(ctx, d.words.sticker, { ...head, y: 0 }, true), nH = textBlock(ctx, d.name, { ...nm, y: 0 }, true);
  const side = 270, total = hH + 12 + side + 12 + nH + 8 + 18 * 1.2;
  let y = cx - total / 2;
  y += textBlock(ctx, d.words.sticker, { ...head, y }) + 12;
  const qrBox = { x: cx - side / 2, y, side };
  qrFrame(ctx, d, cx - side / 2, y, side, 0); y += side + 12;
  y += textBlock(ctx, d.name, { ...nm, y }) + 8;
  wordmark(ctx, cx, y, 18, { tag: false });
  return { qr: qrBox, qrBottom: qrBox.y + side, wifi: null };
}

/** The full-size file: PNG, or a one-page PDF at the exact paper size. */
export async function makeFile(design, d, kind) {
  const D = DESIGNS[design], c = document.createElement('canvas');
  c.width = D.px[0]; c.height = D.px[1];
  drawDesign(c.getContext('2d'), design, d, D.px[0] / D.base[0]);
  const blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not make the picture.'))), kind === 'png' ? 'image/png' : 'image/jpeg', 0.92));
  c.width = c.height = 1; // free the memory at once (phones)
  if (kind === 'png') return blob;
  return new Blob([jpegToPdf(new Uint8Array(await blob.arrayBuffer()), D.px[0], D.px[1], D.pt[0], D.pt[1])], { type: 'application/pdf' });
}
