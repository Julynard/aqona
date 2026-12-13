# Print kit: ready-to-print files for the print shop (backlog D8, part 1)

Date: 2026-12-13. Status: approved in chat (mockup "looks good for now"; approach A chosen).
Mockups: design canvas, page "Print kit" (https://claude.ai/artifact/2URSZfKR8EaeST3cVSsRSB#page-printkit-d8):
PrintKit-Owner (the screen), PrintKit-A4, PrintKit-Standee, PrintKit-Tarp, PrintKit-Sticker.
Builds on D9 (kind of place, PR #77): merge #77 first; this branch is stacked on it.

## Intent
A place signs up and then has to put a QR code up where customers see it. Today there is one A4 page printed
from the browser. The owner (or staff) wants to send ready files to a print shop: the right size, the right
words for their kind of place and language, and the QR that never changes. Without that, setting up is the step
where pilots stall. D8 parts 2 (separate services, own numbers) and 3 (priority lane) are separate work, later.

## Goals
- From the counter page, one "Print kit" page offers four designs, each as a PDF and a PNG at its exact size:
  A4 poster (210 × 297 mm), A5 standee / table tent (148 × 210 mm), tarpaulin (2 × 3 ft, portrait),
  round sticker (4 in).
- Words follow the place's kind (D9) and the counter's language (English / Taglish), switchable on the page;
  an optional extra line (up to 50 characters), e.g. "Para sa Barangay Clearance at Cedula".
- Files are made on the owner's own phone or computer: no new service, no cost (owner chose approach A).
- The QR is the counter's join address, the same one as today, so anything already printed keeps working.
- Pro and Max places get their branding colour and logo, as on today's poster.

## Non-goals
- Separate services / own numbering per service, priority lanes (D8 parts 2 and 3).
- Vector PDFs, CMYK, bleed marks or crop marks. Selling printed standees.
- A ZIP of all files ("Download all" in the mockup is out for now).
- Editing the design (moving things, other fonts, photos).

## Anti-goals
- A QR that isn't exactly the join address (a printed QR that breaks is the worst outcome).
- Files a print shop rejects or prints at the wrong size.
- Asking customers or owners for any personal data.

## Approaches (owner picked A)
- **A. Made in the browser (chosen).** Each design is drawn with the Canvas 2D API at print resolution; PNG from
  the canvas; PDF = one page at the exact paper size holding that picture as a JPEG. Free, works offline once
  open. Raster, not vector: enough for print shops at the resolutions below.
- B. Cloudflare Browser Rendering on the server: vector PDFs, but a paid/limited service and more moving parts.
- C. Print-CSS pages and the browser's "Save as PDF": cheapest, but no PNG, clumsy on phones, wrong margins.

## Sizes and resolution
| Design | Paper | Pixels (PNG and the picture in the PDF) | PDF page (points) |
|---|---|---|---|
| A4 poster | 210 × 297 mm | 2480 × 3508 (300 dpi) | 595.28 × 841.89 |
| A5 standee | 148 × 210 mm | 1748 × 2480 (300 dpi) | 419.53 × 595.28 |
| Tarpaulin | 24 × 36 in | 2400 × 3600 (100 dpi) | 1728 × 2592 |
| Round sticker | 4 × 4 in | 1200 × 1200 (300 dpi) | 288 × 288 |
Every canvas stays under 9 million pixels, below the iPhone Safari canvas limit (about 16.7 million).

## Decisions (owner)
- Where it lives: the counter page, "QR & print kit" (the QR tab grows into it). Who: anyone who can open the
  counter page today (owner and staff), same as the current poster.
- The four sizes above; PDF and PNG for each.
- Words: by kind of place (D9 word) and language; an optional extra line typed on the page.
- Look: as in the mockups (place name, big Anton headline, the extra line as a pill, QR in an accent frame,
  "Scan with your phone camera", the join address, "No app · No sign-up · No phone number", the Aqona wordmark).

## Builder's calls (owner can correct)
- Where: the mockup draws the kit inside the counter page; it's built as the counter's own `/q/<slug>/qr` page
  (opened from the QR tab, same sidebar look), which already has everything it needs.
  The kit replaces the `/q/<slug>/qr` page (it already has the join address, name, branding, logo, Wi-Fi and the
  paused state); the counter page's QR tab links to it ("Open print kit") and keeps Download QR and Copy link.
  The old "Print" button stays on the kit for the A4 poster (browser print), so nothing is lost.
- Free Wi-Fi box (when set and its password never changes): on the A4 poster only, as today.
- A paused counter (over the plan's limit): the kit shows the same paused notice and offers no downloads.
- Words, two sets only (the mockups' clinic headline is replaced by the general one):
  - shop: headline "Order here. We'll buzz your phone." / "Order dito. Ibu-buzz namin ang phone mo.";
    subtitle "Take a number on your phone, then sit down. We buzz you when your order is ready." /
    "Kumuha ng numero sa phone mo, tapos umupo lang. Ibu-buzz ka namin pag ready na ang order mo.";
    sticker "Scan · We'll buzz you" / "I-scan · Ibu-buzz ka namin".
  - every other kind (clinic, office, government, event, other): headline "Take a number here" /
    "Kumuha ng numero dito"; subtitle "Scan, get your number, and wait anywhere. Your phone buzzes when it's your
    turn." / "I-scan, kunin ang numero mo, at maghintay kahit saan. Magbu-buzz ang phone mo pag ikaw na.";
    sticker "Scan for a number" / "Kumuha ng numero".
  - Steps row (A4 only): "Scan · Phone camera", "Get a number · No app, no sign-up", "We buzz you · Even when locked" /
    "I-scan · Camera ng phone", "Kunin ang numero · Walang app", "Ibu-buzz ka · Kahit naka-lock".
  - Which design shows what: A4 = everything (subtitle, steps, Wi-Fi box); standee and tarp = no subtitle, no steps;
    sticker = short headline, QR, name, wordmark only (no extra line: too small).
  The page's language starts on the counter's language setting.
- Kind on the page: a "Words for" switch with two choices, "Shop or food" and "Everything else", starting on
  the saved kind (no saved kind = Shop or food). It changes only the files, never the saved kind, so a place
  set up before D9 can still print the right words.
- Typed extra line: trimmed, up to 50 characters, drawn as text (never HTML); not saved (typed each visit).
- Nothing on top of the QR (owner, 2026-12-13: no "aqona" mark in its middle, unlike the mockups). The Aqona
  wordmark sits at the bottom; a Pro/Max logo sits next to the place's name, as on today's poster.
- QR: drawn from the same QR library already on the page, at the exact pixel size, error correction H,
  with a white quiet zone of at least 4 modules.
- Fonts: the page waits for Anton, Inter and Space Grotesk to load before drawing; if they fail, it draws with
  system fonts and still downloads.
- PDF writer: a small hand-written one (one page, one JPEG image, quality 0.92), no library. Pure functions
  (sizes table, words table, PDF bytes) live in a static file (`public/print-kit.js`) so `node --test` can check
  them; drawing is checked in `npm run browser-check`.
- File names: `aqona-<slug>-<design>.pdf|png`, e.g. `aqona-brgy-san-jose-a4.pdf`.
- Round sticker: the PDF page is square and white around the circle; the print shop cuts it round.
- Tip on the page: "Say 'print at actual size, no resizing'. For the tarpaulin, ask for 2 × 3 ft. Scan the
  printed QR once before you put it up."

## Left to the builder
Exact drawing coordinates (follow the mockups), text wrapping, button states while a file is made,
the tests' exact shape.
