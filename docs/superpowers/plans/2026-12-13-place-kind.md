# Words that fit the place (D9) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Owners pick what kind of place they run (onboarding and Settings); owner and staff pages use the matching word, and customer pages stop saying "shop".

**Architecture:** The kind lives in `organization.metadata` JSON (`{"kind":"clinic"}`), read and written through one module, `src/place-kind.ts`. `/api/app/me` sends each workspace's `kind` and `word`; the owner and staff pages swap the word into `[data-word]` spans and their JS strings. Customer pages get neutral EN/FIL lines (no setting).

**Tech Stack:** Cloudflare Workers + D1 (SQLite `json_extract`/`json_set`), plain HTML pages with inline scripts, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-13-place-kind-design.md`

## Global Constraints

- Kinds and words, exactly: `shop`→"shop", `clinic`→"clinic", `office`→"office", `government`→"office", `event`→"event", `other`→"place". No kind stored (older shops) = `shop`.
- Onboarding labels, in order: "Shop or food", "Clinic", "Office", "Barangay or government", "Event", "Other"; "Other" picked by default.
- No migration. No new step in onboarding. Owner and staff pages stay English only.
- Customer pages (customer, report, unavailable, display) contain no "shop" in visible text in either language.
- Strict CSP: no inline handlers; new controls use `data-click` / `data-change` and an `ACTIONS` entry (`test/pages-csp.test.ts`).
- Home page, privacy, plans text and `/admin` keep "shop".

## Review Focus

- `organization.metadata` that isn't valid JSON (or null): reading gives `shop`, writing replaces it with `{"kind":…}` instead of failing — test in Task 1.
- An unknown kind sent to onboarding or Settings: refused with 400, nothing saved — smoke in Task 2.
- Staff (not owner) changing the kind: 403 — smoke in Task 2.
- A shop with several counters: the word follows the workspace, not the counter's name — covered by `/me` per workspace (Task 2).
- Taglish customer pages: every changed line still has a FIL entry — `test/page-words.test.ts` (Task 5).

---

### Task 1: `src/place-kind.ts`

**Files:**
- Create: `src/place-kind.ts`, `test/place-kind.test.ts`

**Interfaces:**
- Produces:
  - `PLACE_KINDS: readonly PlaceKind[]` (order above), `type PlaceKind = "shop" | "clinic" | "office" | "government" | "event" | "other"`
  - `KIND_LABELS: Record<PlaceKind, string>` (onboarding labels above)
  - `parseKind(v: unknown): PlaceKind | null`
  - `placeWord(kind: PlaceKind | null | undefined): string`
  - `kindFromMetadata(metadata: string | null | undefined): PlaceKind | null` (bad JSON / missing / unknown → null)
  - `KIND_SQL = "case when json_valid(o.metadata) then json_extract(o.metadata, '$.kind') end"` (for selects aliased `o`)
  - `setPlaceKind(db: D1Database, workspaceId: string, kind: PlaceKind): Promise<void>` — `update "organization" set metadata = json_set(case when json_valid(metadata) then metadata else '{}' end, '$.kind', ?) where id = ?`

- [ ] **Step 1: tests** — `placeWord` for all six + `null` → "shop"; `parseKind("clinic")` → "clinic", `parseKind("Clinic")`, `parseKind("x")`, `parseKind(3)` → null; `kindFromMetadata(null)`, `("not json")`, `('{"kind":"nope"}')` → null, `('{"kind":"event","a":1}')` → "event"; `PLACE_KINDS.map(k => KIND_LABELS[k])` equals the label list.
- [ ] **Step 2:** `node --test test/place-kind.test.ts` → FAIL (module missing).
- [ ] **Step 3:** write the module.
- [ ] **Step 4:** test passes.
- [ ] **Step 5:** commit `feat(place-kind): kinds of place and their words`.

### Task 2: API — `/me`, onboarding, Settings

**Files:**
- Modify: `src/app-api.ts` (`workspacesOf`, `/api/app/me`, `/api/app/onboard`, new `POST /api/app/place-kind`)
- Test: `scripts/smoke.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces: `/api/app/me` → each workspace gets `kind: PlaceKind` (null → "shop") and `word: string`. `POST /api/app/onboard` takes optional `kind` (missing → "other"; unknown → 400 "Pick what kind of place it is."). `POST /api/app/place-kind {workspaceId, kind}` → owner only (403 "Only the owner can change this."), unknown kind 400, ok `{ ok: true, kind, word }`.

- [ ] **Step 1: smoke checks** (where onboarding and team checks already are): onboarding a new owner with `kind: "clinic"` → `/me` workspace `kind === "clinic"`, `word === "clinic"`; owner A's existing workspace with no kind → `kind "shop"`; `place-kind` with `"government"` → `word "office"`; `"nope"` → 400; staff B → 403; onboarding with `kind: "nope"` → 400 and no workspace made.
- [ ] **Step 2:** implement; `npm run check` clean.
- [ ] **Step 3:** `npm test`, then smoke (dev with the smoke env file) → new checks PASS.
- [ ] **Step 4:** commit `feat(place-kind): kind in /me, onboarding and settings API`.

### Task 3: Onboarding and owner app (`src/pages/app.html`)

**Files:** Modify `src/pages/app.html`

- [ ] **Step 1:** on the "Your shop" step, above the name field: label "What kind of place is it?" and six chip buttons (`data-click="pickKind"`, `data-kind`, `aria-pressed`), "Other" pressed. The heading `What's your shop called?` becomes `What's your <word> called?` and follows the pick; the label "Business name" becomes "Name". Send `kind` with the onboard call. Step bar "Your shop" → "Your place" (fixed, before a kind exists).
- [ ] **Step 2:** owner app texts use the current workspace's `word` via a `W()` helper: "Switch shop", "Your shops", "Finish and open my shop", "Create your shop", "This shop has no counter yet.", "Deletes your account, your shop, …", "Aqona turned this shop off…", "Could not load your shop." (multi-workspace menus keep "Your places" when kinds differ: use "Your places" if any two words differ).
- [ ] **Step 3:** `npm test` (CSP test sees the new ACTIONS entry); `npm run browser-check` passes; screenshot onboarding step 2 at 390×844 with Clinic picked.
- [ ] **Step 4:** commit `feat(place-kind): onboarding asks what kind of place`.

### Task 4: Counter page (`src/pages/staff.html`)

**Files:** Modify `src/pages/staff.html`

- [ ] **Step 1:** Settings (owner only) gets a section "Kind of place": a `<select id="placeKind" data-change="savePlaceKind">` with the six labels; saving calls `POST /api/app/place-kind`, updates `ME_HERE.kind/word` and re-applies words; note "Changes the words on your pages. Customers always see your name."
- [ ] **Step 2:** visible "shop" → `<span data-word>shop</span>` (filled from `ME_HERE.word` once `/api/app/me` answers): "Switch shop", "Your shop" (fallbacks), "Your shops", "Only people at the shop", "Only phones at the shop can take a number", "Every counter in this shop shows the same menu/promos", "Shop location saved…".
- [ ] **Step 3:** `npm test`; `npm run browser-check`; screenshot Settings with Clinic.
- [ ] **Step 4:** commit `feat(place-kind): counter page words and setting`.

### Task 5: Customer and public pages say no "shop"

**Files:** Modify `src/pages/customer.html`, `report.html`, `unavailable.html`, `display.html`, `login.html`, `invite.html`; Test: `test/page-words.test.ts`

Lines (EN / FIL):
- nearTitle: "For people here" / "Para sa mga nandito"
- report: "Report this place" / "I-report ang lugar na ito" (customer, unavailable); report.html titleNoShop the same; `<title>Report · Aqona</title>`
- menuPay: ", in cash or their GCash there. Never send money from this page." / ", cash man o GCash nila doon. Huwag magpadala ng pera mula sa page na ito."
- promoAlt: "Promo {i} of {n}" / "Promo {i} sa {n}"
- unavailable title: "This page is unavailable." / "Hindi available ang page na ito."
- display offBody: "This screen was turned off. Your phone will still buzz." / "Pinatay ang screen na ito. Magbu-buzz pa rin ang phone mo."
- login intro: "For owners and staff. New here? We'll set it up next."; "Go to my shop instead" → "Go to my counter instead"; stub "…then you name your place."; admin-mode "Owner? Sign in here." ; invite: "Ask the owner to send you a new link from their Team page."

- [ ] **Step 1: test** in `test/page-words.test.ts`: for each of the 4 customer pages, no WORDS value (en or fil) matches `/\bshop\b/i`, and the HTML before the first `<script` has no text node matching `/>[^<]*\bshop\b[^<]*</i`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** change the lines above (also the static fallback text in the HTML).
- [ ] **Step 4:** `npm test` PASS; smoke strings that matched old words still pass (grep `scripts/` for the changed lines first).
- [ ] **Step 5:** commit `feat(place-kind): customer pages use neutral words`.

### Task 6: Admin label, docs, full check

**Files:** Modify `src/admin-api.ts` (`shopRows` select adds `KIND_SQL as kind`), `src/pages/admin.html` (kind label after the shop name in list and detail, e.g. "Clinic"; none → "Shop"), `docs/BACKLOG.md` (D9 done), `CLAUDE.md`.

- [ ] **Step 1:** implement; smoke check "admin sees the place's kind".
- [ ] **Step 2:** `npm test`, `npm run check`, `npm run smoke`, `npm run browser-check` — all pass.
- [ ] **Step 3:** commit `feat(place-kind): admin sees the kind; backlog D9 done`.
