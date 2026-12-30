// Opens every page in headless Chrome against a running `npm run dev` and fails on any script error or any
// script the page's security policy blocked. Then clicks a few buttons on each page to prove they still work.
//   node scripts/browser-check.ts [http://127.0.0.1:8787] [1|2|3|4]
// The checks are in 4 parts that don't share a shop. Without a part number all of them run, three at a time (more
// Chromes slow each other down), each in its own process. One after another they take about 9 minutes.
// Uses Chrome's DevTools protocol over Node's built-in WebSocket (no extra packages).

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devLogin } from "./dev-login.ts";
import { localExec as localSql, localRows } from "./local-db.ts";

const B = process.argv[2] ?? "http://127.0.0.1:8787";
const PART = process.argv[3];
if (!PART) {
  const waiting = ["1", "2", "3", "4"];
  let bad = 0;
  const runParts = async () => {
    for (let n = waiting.shift(); n; n = waiting.shift()) {
      // Each part's lines are printed together when it ends, so they don't mix.
      const c = spawn(process.execPath, [import.meta.filename, B, n], { stdio: ["ignore", "pipe", "inherit"] });
      let out = "";
      c.stdout.on("data", (d) => { out += d; });
      const code = await new Promise<number>((done) => c.on("close", (x) => done(x ?? 1)));
      console.log(`\n--- part ${n} ---\n${out.trimEnd()}`);
      if (code) bad++;
    }
  };
  await Promise.all([runParts(), runParts(), runParts()]);
  console.log(bad ? `\n${bad} of 4 parts FAILED` : "\nALL 4 PARTS PASSED");
  process.exit(bad ? 1 : 0);
}
const part = (n: string) => PART === n;
const run = Date.now().toString(36) + "p" + PART;
let fails = 0;
const check = (name: string, ok: boolean, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !extra ? "" : " — " + extra}`); if (!ok) fails++; };

// ---------- set up: an owner with a shop, a ticket, and an admin ----------
const site = (p: string, cookie: string, init: RequestInit = {}) =>
  fetch(B + p, { ...init, headers: { "Content-Type": "application/json", Origin: B, Cookie: cookie, ...(init.headers as Record<string, string> | undefined) } });
const owner = await devLogin(`browser-${run}@example.com`, B);
const shop = (await (await site("/api/app/onboard", owner, { method: "POST", body: JSON.stringify({ businessName: `Browser Shop ${run}` }) })).json()) as { slug: string; workspaceId: string };
// A staff invite, and a test checkout (needs PAYMENT_PROVIDER=simulated with PAYMENT_TEST_EVERYONE=1 locally).
const invite = (await (await site("/api/app/invites", owner, { method: "POST", body: JSON.stringify({ workspaceId: shop.workspaceId, email: `staff-${run}@example.com` }) })).json()) as { link?: string };
const checkout = (await (await site("/api/app/billing/checkout", owner, { method: "POST", body: JSON.stringify({ workspaceId: shop.workspaceId, plan: "pro", cycle: "month" }) })).json()) as { url?: string };
const Q = "/q/" + shop.slug;
const ticket = (await (await fetch(B + Q + "/api/join", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "10.7.7.7", "x-captcha-response": "XXXX.DUMMY.TOKEN.XXXX" }, body: "{}" })).json()) as { id: string };
// One sign-in code per email at a time, so only one part signs the shared admin in.
const admin = part("4") ? await devLogin("smoke-admin@aqona.test", B) : "";
// One menu photo (a 1×1 PNG) on the shop; a second shop with no menu.
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const menuUp = await fetch(B + "/api/app/menu/photo?workspaceId=" + shop.workspaceId + "&w=1&h=1", { method: "PUT", headers: { "Content-Type": "image/png", Origin: B, Cookie: owner }, body: PNG });
// One promo on the (Free) shop: the poster and its small copy.
const promoForm = () => { const fd = new FormData(); fd.append("full", new Blob([PNG], { type: "image/png" }), "full"); fd.append("thumb", new Blob([PNG], { type: "image/png" }), "thumb"); return fd; };
const promoUp = await fetch(B + "/api/app/promos/photo?workspaceId=" + shop.workspaceId + "&w=1&h=1", { method: "PUT", headers: { Origin: B, Cookie: owner }, body: promoForm() });
const bareOwner = await devLogin(`browser-bare-${run}@example.com`, B);
const bare = (await (await site("/api/app/onboard", bareOwner, { method: "POST", body: JSON.stringify({ businessName: `Bare Shop ${run}` }) })).json()) as { slug: string; workspaceId: string };
const newcomer = await devLogin(`browser-new-${run}@example.com`, B); // signed up, no shop yet: sees onboarding

// ---------- Chrome ----------
const profile = mkdtempSync(join(tmpdir(), "aqona-chrome-"));
// Port 0: Chrome picks a free port and writes it to DevToolsActivePort in its profile. A fixed port can belong to
// another program (on WSL, Windows ports show up here too): the checks then drove a Windows browser, whose
// downloads can't land in a Linux folder.
const chrome = spawn("google-chrome", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
let wsUrl = "";
for (let i = 0; i < 50 && !wsUrl; i++) {
  try { const [port, path] = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (port && path) wsUrl = `ws://127.0.0.1:${port}${path}`; }
  catch {}
  if (!wsUrl) await new Promise((r) => setTimeout(r, 200));
}
if (!wsUrl) throw new Error("Chrome didn't start (no DevToolsActivePort)");
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let nextId = 0;
const pending = new Map<number, (v: { result?: Record<string, unknown>; error?: unknown }) => void>();
const events: { method: string; params: Record<string, unknown>; sessionId?: string }[] = [];
ws.addEventListener("message", (e) => {
  const m = JSON.parse(String(e.data));
  if (m.id && pending.has(m.id)) { pending.get(m.id)!(m); pending.delete(m.id); } else if (m.method) events.push(m);
});
const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> =>
  new Promise((res, rej) => {
    const id = ++nextId;
    pending.set(id, (m) => (m.error ? rej(new Error(method + " " + JSON.stringify(m.error))) : res(m.result ?? {})));
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Opens `path` (with `cookie`), waits, and returns the problems seen plus a function to run JS in the page. */
async function open(path: string, cookie = "", size?: { w: number; h: number }) {
  const { targetId } = (await send("Target.createTarget", { url: "about:blank" })) as { targetId: string };
  const { sessionId } = (await send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
  for (const d of ["Page", "Runtime", "Log", "Network"]) await send(d + ".enable", {}, sessionId);
  await send("Network.clearBrowserCookies", {}, sessionId);
  for (const c of cookie.split(/;\s*/).filter(Boolean)) {
    const [name, ...v] = c.split("=");
    await send("Network.setCookie", { name, value: v.join("="), url: B }, sessionId);
  }
  // Blocked scripts and handlers show up as "securitypolicyviolation" events; collect them in the page.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: "window.__csp=[];document.addEventListener('securitypolicyviolation',e=>window.__csp.push(e.violatedDirective+' '+(e.blockedURI||'inline')+' '+(e.sample||'')))" }, sessionId);
  if (size) await send("Emulation.setDeviceMetricsOverride", { width: size.w, height: size.h, deviceScaleFactor: 1, mobile: false }, sessionId);
  const start = events.length;
  await send("Page.navigate", { url: B + path }, sessionId);
  await sleep(2500);
  const evalIn = async (expr: string) => ((await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, sessionId)) as { result: { value: unknown } }).result.value;
  const problems = () => [
    ...events.slice(start).filter((e) => e.sessionId === sessionId && e.method === "Runtime.exceptionThrown")
      .map((e) => "error: " + JSON.stringify((e.params.exceptionDetails as { exception?: { description?: string }; text?: string }).exception?.description ?? (e.params.exceptionDetails as { text?: string }).text).slice(0, 200)),
    ...events.slice(start).filter((e) => e.sessionId === sessionId && e.method === "Log.entryAdded" && (e.params.entry as { level: string; source: string }).level === "error" && (e.params.entry as { source: string }).source !== "network")
      .filter((t) => !/navigator\.vibrate because user hasn't tapped/.test((t.params.entry as { text: string }).text)).map((e) => "log: " + (e.params.entry as { text: string }).text.slice(0, 200)),
  ];
  const close = () => send("Target.closeTarget", { targetId });
  return { evalIn, problems, close };
}

async function page(name: string, path: string, cookie = "", clicks: [string, string, string][] = [], attack = false, size?: { w: number; h: number }) {
  const p = await open(path, cookie, size);
  for (const [what, action, proof] of clicks) {
    await p.evalIn(action);
    await sleep(700);
    let ok = (await p.evalIn(proof)) === true;
    // A busy computer can be slower than the check expects: look again for a few seconds before calling it a failure.
    for (let i = 0; i < 5 && !ok; i++) { await sleep(1000); ok = (await p.evalIn(proof)) === true; }
    check(`${name}: ${what}`, ok, ok ? "" : String(await p.evalIn("(document.querySelector('#list') || document.body).innerText.replace(/\\s+/g, ' ').slice(0, 300)")));
  }
  if (attack) { await p.close(); return; } // the page was attacked on purpose: its blocked-script log is expected
  const csp = (await p.evalIn("window.__csp")) as string[];
  const all = [...p.problems(), ...csp.map((c) => "blocked: " + c)];
  check(`${name}: no script errors or blocked scripts`, all.length === 0, all.join(" | "));
  await p.close();
}

const q = (sel: string) => `document.querySelector(${JSON.stringify(sel)})`;
const shown = (sel: string) => `!${q(sel)}.classList.contains('hide')`;
const spreadOut = `typeof retryDelay === 'function' && typeof startPollingSoon === 'function' && (() => { const d = [...Array(300)].map(() => retryDelay(0)), big = [...Array(300)].map(() => retryDelay(9)); return Math.min(...d) >= 500 && Math.max(...d) <= 3500 && Math.max(...d) - Math.min(...d) > 1500 && Math.max(...big) <= 24500 && Math.min(...big) >= 7500; })()`;
const later = (ms: number, cond: string) => `new Promise(r => setTimeout(() => r(${cond}), ${ms}))`;
try {
  // ---------- part 1: what customers and visitors see ----------
  if (part("1")) {
  await page("home", "/");
  await page("about", "/about");
  // The policy is really on: injected markup with an inline handler must not run (and is reported).
  await page("privacy", "/privacy");
  await page("not found", "/q/does-not-exist-zz", "", [
    ["shows the customer words", "0", `!document.getElementById('forCustomer').hidden && document.getElementById('forStaff').hidden`],
    ["…in Taglish too", "setLang('fil'); 0", `document.querySelector('h1:not([hidden])') && document.getElementById('forCustomer').querySelector('h1').textContent === 'Hindi namin mahanap ang pila na ito.'`],
    // The language choice is kept on the phone: forget it, so later pages follow their counter's language.
    ["back to English", "setLang('en'); localStorage.removeItem('aqonaLang'); 0", "true"],
  ]);
  await page("not found: staff link", "/q/does-not-exist-zz/staff", "", [
    ["offers the dashboard", "0", `!document.getElementById('forStaff').hidden && document.querySelector('#forStaff a.btn').getAttribute('href') === '/app'`],
  ]);
  await page("attack", "/privacy", "", [["an injected inline handler is blocked", `document.body.insertAdjacentHTML('beforeend', '<img src="x" onerror="window.__pwned=1">'); 0`,
    `new Promise(r => setTimeout(() => r(window.__pwned === undefined && window.__csp.length > 0), 500))`]], true);
  await page("login", "/login", "", [
    // A form's submit goes through its action (data-submit): handled in the page, never sent as a plain GET.
    ["Email me a code is handled by the page (not sent as a plain form)", `window.__sub = new Event('submit', { bubbles: true, cancelable: true }); ${q("#stepEmail")}.dispatchEvent(window.__sub); 0`,
      `window.__sub.defaultPrevented === true`],
  ]);
  check("menu photo added for the checks", menuUp.ok, String(menuUp.status));
  await page("join page", Q, "", [
    ["Report link points at the form", "0", `${q(".reportLink")}.getAttribute('href').endsWith('/report')`],
    ["See the menu opens the viewer", `${q("#menuBtnJoin")}.click()`, `!${q("#menuView")}.classList.contains('hide') && ${q("#menuCount")}.textContent.includes('photo 1 of 1')`],
    ["Escape closes the menu", `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 0`,
      `${q("#menuView")}.classList.contains('hide') && document.activeElement === ${q("#menuBtnJoin")}`],
    ["broken photo shows the message", `MENU[0].url = '/menu/x'; openMenu(); 0`,
      `new Promise(r => setTimeout(() => r(!${q("#menuFailed")}.classList.contains('hide') && ${q("#menuImg")}.classList.contains('hide')), 1500))`],
    ["the menu's Take a number closes it", `${q("#menuTake")}.click()`, `${q("#menuView")}.classList.contains('hide') && document.activeElement === ${q("#joinBtn")}`],
    ["promo card shows the small copy", "0", `!${q("#promoBox")}.classList.contains('hide') && ${q("#promoThumb")}.src.endsWith(PROMOS[0].thumbUrl) && !${q("#promoThumb")}.src.endsWith(PROMOS[0].url)`],
    ["tapping the promo opens it full size", `${q("#promoCard")}.click()`, `!${q("#promoView")}.classList.contains('hide') && ${q("#promoCount")}.textContent.includes('Promo 1 of 1') && ${q("#promoImg")}.src.endsWith(PROMOS[0].url)`],
    ["Escape closes the promo", `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 0`,
      `${q("#promoView")}.classList.contains('hide') && document.activeElement === ${q("#promoCard")}`],
    ["broken promo shows the message", `window.__pu = PROMOS[0].url; PROMOS[0].url = '/promo/x'; openPromo(); 0`,
      `new Promise(r => setTimeout(() => r(!${q("#promoFailed")}.classList.contains('hide') && ${q("#promoImg")}.classList.contains('hide')), 1500))`],
    ["Close closes the promo", `${q("#promoClose")}.click(); PROMOS[0].url = window.__pu; 0`, `${q("#promoView")}.classList.contains('hide')`],
    // (A click from here isn't a real tap, so only check that the button started taking a number.)
    ["Take a number starts", `${q("#joinBtn")}.click()`, `${q("#joinBtn")}.textContent === 'Taking a number…'`],
  ]);
  await page("ticket page: promos", Q + "/t/" + ticket.id, "", [
    ["the promo card comes after the alert setup", "0", `!${q("#promoBox")}.classList.contains('hide') && !!(${q("#extras")}.compareDocumentPosition(${q("#promoBox")}) & Node.DOCUMENT_POSITION_FOLLOWING)`],
    ["with promos the place number is smaller", "0", `parseFloat(getComputedStyle(${q("#placeN")}).fontSize) <= 150`],
    ["Next promo moves on", `PROMOS.push(Object.assign({}, PROMOS[0])); ${q("#promoCard")}.click(); ${q("#promoNextBtn")}.click(); 0`, `${q("#promoCount")}.textContent.includes('Promo 2 of 2')`],
    ["called while a promo is open closes it", `applyView({ status: 'buzzing', place: null, waitMin: null, claimLeftMs: 300000 }); 0`,
      `new Promise(r => setTimeout(() => r(${q("#promoView")}.classList.contains('hide') && !${q("#readyView")}.classList.contains('hide') && ${q("#promoBox")}.classList.contains('hide')), 1500))`],
  ], false, { w: 390, h: 844 });
  // 2: queue updates (someone joins, Notify, Done) every second must not hold the card on promo 1.
  await page("ticket page: promos keep turning in a rush", Q + "/t/" + ticket.id, "", [
    ["the card moves on while updates arrive", `PROMOS.push(Object.assign({}, PROMOS[0])); promoScreen(false); promoScreen(true); window.__a = promoAt;
      const iv = setInterval(() => applyView({ status: 'waiting', place: 2, waitMin: 3, claimLeftMs: null }), 1000); setTimeout(() => clearInterval(iv), 9500); 0`,
      `new Promise(r => setTimeout(() => r(promoAt !== window.__a), 10000))`],
  ], false, { w: 390, h: 844 });
  await page("ticket page", Q + "/t/" + ticket.id, "", [
    // After a deploy every connection drops at once: retries are spread out at random, and checking starts a few seconds later.
    ["reconnects are spread out", "0", spreadOut],
    ["See the menu opens from the ticket", `${q("#menuBtnWait")}.click()`, `!${q("#menuView")}.classList.contains('hide') && !${q("#menuBar")}.classList.contains('hide') && ${q("#menuTake")}.classList.contains('hide')`],
    ["next and previous stay on the only photo", `${q("#menuNextBtn")}.click(); ${q("#menuPrevBtn")}.click(); 0`, `${q("#menuCount")}.textContent.includes('photo 1 of 1')`],
    ["tap to zoom", `${q("#menuImg")}.click()`, `${q("#menuView")}.classList.contains('zoomed')`],
    ["called while the menu is open closes it", `applyView({ status: 'buzzing', place: null, waitMin: null, claimLeftMs: 300000 }); 0`,
      `new Promise(r => setTimeout(() => r(${q("#menuView")}.classList.contains('hide') && !${q("#readyView")}.classList.contains('hide')), 1500))`],
  ]);
  // A reopened ticket page can't make sound until a tap (browser rule). Staff ringing it again must still reach the
  // customer: the Ringing screen asks for a tap, and a tap anywhere turns sound on and starts ringing.
  await page("ticket page reopened while ringing", Q + "/t/" + ticket.id, "", [
    ["the Ringing screen asks for a tap", `applyView({ status: 'buzzing', place: null, waitMin: null, claimLeftMs: 300000 }); 0`,
      `new Promise(r => setTimeout(() => r(!${q("#readyView")}.classList.contains('hide') && !${q("#hearBtn")}.classList.contains('hide') && !soundOn), 1000))`],
    ["a tap anywhere turns sound on and rings", `${q("#readyHead")}.click(); 0`, `soundOn && beepTimer != null && ${q("#hearBtn")}.classList.contains('hide')`],
    ["I'm on my way still stops the ringing", `${q("#claimBtn")}.click(); 0`, `beepTimer == null`],
    ["Time's up turns the ticket yellow with ink text", `applyView({ status: 'noshow', place: null, waitMin: null, claimLeftMs: 0 }); 0`,
      `new Promise(r => setTimeout(() => r(${q("#readyHead")}.textContent === "Time's up." && getComputedStyle(${q(".readybox")}).backgroundColor === 'rgb(255, 229, 138)' && getComputedStyle(${q("#readyHead")}).color === 'rgb(10, 42, 74)'), 800))`],
  ]);
  await page("ticket page reopened while waiting", Q + "/t/" + ticket.id, "", [
    ["a tap anywhere turns sound on", `applyView({ status: 'waiting', place: 2, waitMin: 3, claimLeftMs: null }); ${q("#placeN")}.click(); 0`,
      `soundOn && ${q("#btn")}.classList.contains('hide') && beepTimer == null`],
    ["a later Notify rings", `applyView({ status: 'buzzing', place: null, waitMin: null, claimLeftMs: 300000 }); 0`,
      `new Promise(r => setTimeout(() => r(beepTimer != null && ${q("#hearBtn")}.classList.contains('hide')), 1000))`],
  ]);
  await page("join page, no menu", "/q/" + bare.slug, "", [["no menu, no button", "0", `${q("#menuBtnJoin")}.classList.contains('hide') && !!${q("#joinBtn")}`],
    ["no promos, no card, full-size ticket", "0", `${q("#promoBox")}.classList.contains('hide') && !document.body.classList.contains('hasPromos')`]]);
  await page("display", Q + "/display", "", [["reconnects are spread out", "0", spreadOut]]);
  // TV with the shop's promo (Free: 1), Wi-Fi and the join QR on: three columns, nothing spills over.
  const settings = (body: Record<string, unknown>) => site(Q + "/api/settings", owner, { method: "POST", body: JSON.stringify(body) });
  check("Wi-Fi on for the TV checks", (await settings({ wifiOn: true, wifiSsid: "Browser Shop Guest", wifiPass: "milktea123", wifiOpen: false })).ok);
  const fits = `[...document.querySelectorAll('.screen > section, .side > section')].filter(e => !e.classList.contains('hide')).every(e => e.scrollHeight <= e.clientHeight + 1 && e.scrollWidth <= e.clientWidth + 1)`;
  const tvView = `render({ type: 'display', queueName: '', calling: [7, 6, 5, 4], preparing: [8, 9, 10, 11, 12, 13, 14, 15, 16], waitMin: 12, off: false, qr: true, promos: true, language: 'en', wifi: { ssid: 'Browser Shop Guest', pass: 'milktea123', qr: 'WIFI:T:WPA;S:Browser Shop Guest;P:milktea123;;' } }); 0`;
  for (const [w, h] of [[1920, 1080], [1280, 720]] as const) {
    await page(`display with promos ${w}×${h}`, Q + "/display", "", [
      ["three columns with the full poster", tvView, `${shown("#comeCounter")} && ${shown("#notYet")} && document.querySelector('.screen').classList.contains('promos') && !${q("#promoCol")}.classList.contains('hide') && ${q("#promoImg")}.src.endsWith(PROMOS[0].url) && getComputedStyle(document.querySelector('.screen')).gridTemplateColumns.split(' ').length === 3`],
      ["Now calling numbers stay at least 5.8vw", "0", `parseFloat(getComputedStyle(document.querySelector('.tk .n')).fontSize) >= innerWidth * 0.058 - 0.5`],
      ["nothing spills over", "0", `new Promise(r => setTimeout(() => r(${fits}), 800))`],
    ], false, { w, h });
  }
  await page("display with promos, screen upright", Q + "/display", "", [
    ["stacks in one column with big numbers", tvView, `getComputedStyle(document.querySelector('.screen')).gridTemplateColumns.split(' ').length === 1 && parseFloat(getComputedStyle(document.querySelector('.tk .n')).fontSize) >= innerWidth * 0.15`],
  ], false, { w: 768, h: 1024 });
  await page("display: a broken promo is skipped", Q + "/display", "", [
    ["the next promo shows, no broken image", `window.__pu = promoList[0].url; promoList = [Object.assign({}, promoList[0], { url: '/promo/x' }), promoList[0]]; promoIdx = 0; showPromo(); 0`,
      `new Promise(r => setTimeout(() => r(${q("#promoImg")}.src.endsWith(window.__pu) && !${q("#promoCol")}.classList.contains('hide')), 1500))`],
    ["all broken: the column goes", `promoList = [Object.assign({}, promoList[0], { url: '/promo/y' })]; promoIdx = 0; showPromo(); 0`,
      `new Promise(r => setTimeout(() => r(${q("#promoCol")}.classList.contains('hide') && !document.querySelector('.screen').classList.contains('promos')), 1500))`],
    ["the 15-minute refresh tries a failed poster again, never a broken image", `applyPromoList([Object.assign({}, PROMOS[0], { url: '/promo/y' })]); 0`,
      `new Promise(r => setTimeout(() => r(typeof applyPromoList === 'function' && ${q("#promoCol")}.classList.contains('hide')), 1500))`],
  ], false, { w: 1920, h: 1080 });
  // Nothing to show: an empty ticket under Now calling, a ticket stack under Preparing pointing at the QR.
  const emptyView = (preparing: number[], qr = true) => `render({ type: 'display', queueName: '', calling: [], preparing: [${preparing.join(",")}], waitMin: null, off: false, qr: ${qr}, promos: true, language: 'en', wifi: { ssid: 'Browser Shop Guest', pass: 'milktea123', qr: 'WIFI:T:WPA;S:Browser Shop Guest;P:milktea123;;' } }); 0`;
  for (const [w, h] of [[1920, 1080], [1280, 720]] as const) {
    await page(`display, nothing to show ${w}×${h}`, Q + "/display", "", [
      ["all empty: the empty ticket and the stack, pointing at the QR", emptyView([]),
        `${shown("#noCalls")} && !!${q("#noCalls svg")} && ${shown("#noLine")} && !!${q("#noLine svg")} && ${shown("#noLineHint")} && ${q("#noCallsHint")}.textContent === 'Take a number and we’ll call you here.' && ${q("#comeCounter")}.classList.contains('hide') && ${q("#notYet")}.classList.contains('hide')`],
      ["nothing spills over", "0", fits],
      ["people in line, no one called: the stack goes", emptyView([8, 9]),
        `${shown("#noCalls")} && ${q("#noLine")}.classList.contains('hide') && ${q("#noCallsHint")}.textContent === 'Numbers show here when staff call them.'`],
      ["QR hidden: no pointing at it", emptyView([], false), `${shown("#noLine")} && ${q("#noLineHint")}.classList.contains('hide')`],
      ["Taglish", `render({ type: 'display', queueName: '', calling: [], preparing: [], waitMin: null, off: false, qr: true, promos: true, language: 'fil' }); 0`,
        `${q("#noLine")}.textContent.includes('Wala pang nakapila.')`],
    ], false, { w, h });
  }
  // The promo runs edge to edge down the right side; the next one slides in.
  await page("display: promo edge to edge", Q + "/display", "", [
    ["the promo touches the top, right and bottom of the screen", tvView,
      `new Promise(r => setTimeout(() => { const b = ${q("#promoCol")}.getBoundingClientRect(); r(Math.abs(b.right - innerWidth) < 2 && Math.abs(b.top) < 2 && Math.abs(b.bottom - innerHeight) < 2); }, 800))`],
    ["a poster wider than the column fills it and pans across", "0", `${q("#promoImg")}.classList.contains('pan') && !${q("#promoImg")}.classList.contains('whole') && getComputedStyle(${q("#promoImg")}).animationName.includes('pan')`],
    ["the next promo slides in", `promoList = [promoList[0], Object.assign({}, promoList[0], { url: promoList[0].url + '?2' })]; promoIdx = 1; showPromo(); 0`,
      `${q("#promoOld")}.classList.contains('going') && ${q("#promoImg")}.classList.contains('coming')`],
  ], false, { w: 1920, h: 1080 });
  check("promos switched off for this counter", (await settings({ displayPromos: false, wifiOn: false })).ok);
  await page("display with promos switched off", Q + "/display", "", [
    ["two columns, no promo", "0", `!document.querySelector('.screen').classList.contains('promos') && ${q("#promoCol")}.classList.contains('hide')`],
  ], false, { w: 1920, h: 1080 });
  check("promos switched back on", (await settings({ displayPromos: true })).ok);
  await page("display, shop without promos", "/q/" + bare.slug + "/display", "", [
    ["two columns, no promo", "0", `!document.querySelector('.screen').classList.contains('promos') && ${q("#promoCol")}.classList.contains('hide')`],
  ], false, { w: 1920, h: 1080 });
  await page("report form", Q + "/report", "", [["send without a reason says what's missing", `${q("#send")}.click()`, `${q("#reasonErr")}.textContent.includes("Pick") && ${q("#err")}.textContent === ''`]]);
  }
  // ---------- part 2: the owner's counter page ----------
  if (part("2")) {
  await page("counter page", Q + "/staff", owner, [
    // D9: the shop was made without a kind (Other), so the counter page says "place" and Settings shows Other.
    ["the counter page uses the place's word", "0", later(1500, `[...document.querySelectorAll('[data-word]')].every(e => e.textContent === 'place') && ${q("#placeKind")}.value === 'other'`)],
    // Aqona's own pop-up, never the browser's: Start a new day asks, Cancel and Esc close it without resetting.
    ["Start a new day asks in Aqona's pop-up, starting on Cancel", `window.__native = 0; window.confirm = window.prompt = window.alert = () => { window.__native = 1; }; ${q("[data-click=startNewDay]")}.click(); 0`,
      later(500, `${q("#aqm")}.open && ${q("#aqmTitle")}.textContent === 'Start a new day now?' && ${q("#aqm .aqm-1")}.textContent === 'Start new day' && document.activeElement === ${q("#aqm .aqm-2")} && window.__native === 0`)],
    ["Cancel closes it", `${q("#aqm .aqm-2")}.click(); 0`, later(300, `!${q("#aqm")}.open`)],
    ["Esc closes it too", `${q("[data-click=startNewDay]")}.click(); setTimeout(() => ${q("#aqm")}.dispatchEvent(new Event('cancel', { cancelable: true })), 300); 0`, later(700, `!${q("#aqm")}.open && window.__native === 0`)],
    // Sidebar (owner, 2026-12-06): Home · Setup · Insights · Settings; locked items carry a "Pro" tag; staff see Home and part of Setup.
    ["the sidebar groups: Home, Setup, Insights, Settings", "0", `JSON.stringify([...document.querySelectorAll('#groups .gtitle')].map(e => e.textContent)) === '["Home","Setup","Insights","Settings"]'`],
    ["locked items say Pro; Settings keeps its name", "0", `${q("[data-key=branding] .protag")}?.textContent === 'Pro' && ${q("[data-key=log] .protag")}?.textContent === 'Pro' && ${q("[data-key=settings] .lbl")}.textContent === 'Settings'`],
    ["Free owners see Billing; it opens the upgrade pop-up", `${q("[data-click=go][data-key=plan]")}.click()`, later(400, `${q("#upg")}.open && ${q("[data-key=plan] .lbl")}.textContent === 'Billing'`)],
    ["paid owners: Billing goes to the billing page", `${q("#upg")}.close(); PLAN = 'pro'; renderNav(); window.__bill = ${q("#groups a[data-key=billing]")}?.getAttribute('href') || ''; PLAN = 'free'; renderNav(); 0`,
      `window.__bill.startsWith('/app?shop=') && window.__bill.endsWith('#billing')`],
    ["staff see only Home and part of Setup", `${q("#upg")}.close(); 0`, `JSON.stringify(navGroups(false, 'pro').map(([t, items]) => [t, items.map(i => i[0])])) === JSON.stringify([["Home", ["home", "queue"]], ["Setup", ["display", "qr"]]])`],
    // After a deploy every connection drops at once: retries are spread out at random, and checking starts a few seconds later.
    ["reconnects are spread out", "0", spreadOut],
    ["dropdowns use Aqona's look where the browser allows it", "0", `!CSS.supports('appearance', 'base-select') || getComputedStyle(${q("#language")}).appearance === 'base-select'`],
    ["Kiosk mode button works", `${q("[data-click=go][data-key=kiosk]")}.click()`, "location.hash === '#kiosk'"],
    ["Exit kiosk works", `${q(".kioskbar [data-click=exitKiosk]")}.click()`, "location.hash !== '#kiosk'"],
    ["near 300 a day: staff see the count", "state.ticketsToday = 260; renderUsage(); 0", `!${q("#ticketBar")}.classList.contains('hide') && ${q("#ticketBarText")}.textContent === '260 of 300 tickets today.' && ${q("#ticketBarBtn")}.classList.contains('hide')`],
    ["past 300: the owner gets the nudge and an Upgrade button", "state.ticketsToday = 301; renderUsage(); 0", `${q("#ticketBarText")}.textContent.startsWith('You passed 300 tickets today. Pro has no daily limit.') && !${q("#ticketBarBtn")}.classList.contains('hide')`],
    ["under 250: no bar", "state.ticketsToday = 10; renderUsage(); 0", `${q("#ticketBar")}.classList.contains('hide')`],
    ["a repeat call shows which call it is", `render(Object.assign({}, state, { tickets: [
      { id: 'c1', num: 7, name: '', status: 'buzzing', createdAt: Date.now(), online: true, push: true, alert: 'sent', calls: 3 },
      { id: 'c2', num: 8, name: '', status: 'buzzing', createdAt: Date.now(), online: true, push: true, alert: 'sent', calls: 1 },
      { id: 'c3', num: 9, name: '', status: 'done', createdAt: Date.now(), online: false, push: true, alert: 'sent', calls: 2 }] })); 0`,
      `[...document.querySelectorAll('#list .pill .callN')].map(e => e.textContent + '|' + e.getAttribute('aria-label')).join() === '×3|3rd call'`],
    ["the sidebar opens Settings", `${q("[data-click=go][data-key=settings]")}.click()`, "location.hash === '#settings'"],
    ["a settings box saves when ticked (change event)", `${q("#dispOn")}.click()`, `new Promise(r => setTimeout(() => r(/Saved/.test(${q("#dispMsg")}.textContent)), 1500))`],
    ["Wi-Fi password Show/Hide works", `${q("#wifiShow")}.click()`, `${q("#wifiPass")}.type === 'text' && ${q("#wifiShow")}.textContent === 'Hide'`],
    ["back to the counter", `${q("[data-click=go][data-key=queue]")}.click()`, "location.hash === '#queue'"],
    ["Notify on a ticket works", `[...document.querySelectorAll('#list button')].find(b => /Notify/.test(b.textContent)).click()`, `[...document.querySelectorAll('#list')].some(l => /Notified|Sending|Alert/.test(l.textContent))`],
    // The ticket's Done button goes away once it's done.
    ["Done on a ticket works", `window.__done = document.querySelector('#list [data-a=done]').dataset.id; document.querySelector('#list [data-a=done]').click()`,
      `new Promise(r => setTimeout(() => r(!document.querySelector('#list [data-a=done][data-id="' + window.__done + '"]')), 1500))`],
  ]);
  // Menu tab (owner): 4 photos stored, so adding 3 more fits only 1.
  for (let i = 0; i < 3; i++) await fetch(B + "/api/app/menu/photo?workspaceId=" + shop.workspaceId + "&w=1&h=1", { method: "PUT", headers: { "Content-Type": "image/png", Origin: B, Cookie: owner }, body: PNG });
  const tiles = `[...document.querySelectorAll('#menuGrid .mtile')]`;
  // A QR (drawn by the page's own QR library) on a white margin, as a printed sign would have.
  const qrBlob = `(async () => { const d = document.createElement('div'); new QRCode(d, { text: 'https://example.com/pay', width: 240, height: 240 }); await new Promise(r => setTimeout(r, 300));
    const src = d.querySelector('canvas'); const c = document.createElement('canvas'); c.width = c.height = 400; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 400, 400); x.drawImage(src, 80, 80);
    return new Promise(r => c.toBlob(r, 'image/png')); })()`;
  const plainFile = (name: string, colour: string) => `new Promise(r => { const c = document.createElement('canvas'); c.width = 120; c.height = 80; const x = c.getContext('2d'); x.fillStyle = '${colour}'; x.fillRect(0, 0, 120, 80); c.toBlob(b => r(new File([b], '${name}', { type: 'image/png' })), 'image/png'); })`;
  await page("counter page: menu", Q + "/staff", owner, [
    ["the sidebar opens Menu", `${q("[data-click=go][data-key=menu]")}.click()`, later(2000, `location.hash === '#menu' && ${tiles}.length === 4 && ${q("#menuCountOwner")}.textContent === '4 of 5'`)],
    ["a photo with a QR code is found", `window.__qr = null; ${qrBlob}.then(b => hasQr(b)).then(v => { window.__qr = v; }); 0`, later(9000, "window.__qr === true")],
    ["a plain photo has no QR code", `window.__plain = null; ${plainFile("a.png", "#c33")}.then(f => hasQr(f)).then(v => { window.__plain = v; }); 0`, later(6000, "window.__plain === false")],
    // The backup reader (no BarcodeDetector) looks for QR codes only: a barcode or misread text must not block a photo.
    ["the backup reader looks for QR codes only", `window.__fmt = null; loadQrLib().then(L => { window.__fmt = JSON.stringify(qrScanConfig(L).formatsToSupport) === JSON.stringify([L.Html5QrcodeSupportedFormats.QR_CODE]); }); 0`,
      later(6000, "window.__fmt === true")],
    ["unreadable file is refused with a message", `addMenuFiles([new File(['not an image'], 'x.jpg', { type: 'image/jpeg' })]); 0`,
      later(3000, `/Couldn't read x\.jpg/.test(${q("#menuMsg")}.textContent) && ${tiles}.length === 4`)],
    ["only the photos that fit are sent", `Promise.all([${plainFile("a.png", "#c33")}, ${plainFile("b.png", "#3c3")}, ${plainFile("c.png", "#33c")}]).then(fs => addMenuFiles(fs)); 0`,
      later(12000, `${tiles}.length === 5 && /2 photos were left out/.test(${q("#menuMsg")}.textContent) && ${q("#menuFile")}.disabled`)],
    ["reorder with the arrows saves", `window.__ids = ${tiles}.map(t => t.dataset.id); ${q("#menuGrid .mtile [data-click=menuLater]")}.click(); 0`,
      later(2500, `${tiles}[0].dataset.id === window.__ids[1] && ${tiles}[1].dataset.id === window.__ids[0]`)],
    ["photos keep the phone's rotation (EXIF)", `window.__orient = null; const cib = window.createImageBitmap; window.createImageBitmap = (f, o) => { window.__orient = o && o.imageOrientation; return cib(f, o); };
      ${plainFile("r.png", "#888")}.then(f => shrinkPhoto(f)).finally(() => { window.createImageBitmap = cib; }); 0`, later(3000, "window.__orient === 'from-image'")],
    ["two fast arrow clicks make one move, saved once", `window.__ids = ${tiles}.map(t => t.dataset.id); ${q("#menuGrid .mtile [data-click=menuLater]")}.click(); ${q("#menuGrid .mtile [data-click=menuLater]")}.click(); 0`,
      later(3000, `${tiles}[0].dataset.id === window.__ids[1] && ${tiles}[1].dataset.id === window.__ids[0] && ${tiles}[2].dataset.id === window.__ids[2] && !${q("#menuGrid .mtile [data-click=menuLater]")}.disabled`)],
    ["reorder by dragging saves", `(() => { const ts = ${tiles}; window.__ids = ts.map(t => t.dataset.id); ts[2].scrollIntoView(); const a = ts[0].getBoundingClientRect(), b = ts[2].getBoundingClientRect();
      const ev = (type, x, y, el) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 7, isPrimary: true, pointerType: 'mouse', button: 0 }));
      ev('pointerdown', a.left + 30, a.top + 30, ts[0]); ev('pointermove', b.left + 20, b.top + 20, document); ev('pointermove', b.left + b.width / 2, b.top + b.height / 2, document); ev('pointerup', b.left + b.width / 2, b.top + b.height / 2, document); return 0; })()`,
      later(2500, `${tiles}[2].dataset.id === window.__ids[0] && ${tiles}[0].dataset.id === window.__ids[1]`)],
    ["delete asks in Aqona's pop-up, then removes the photo", `${q("#menuGrid .mtile [data-click=menuDelete]")}.click(); setTimeout(() => { window.__aqm = ${q("#aqm.danger")}?.open && ${q("#aqmTitle")}.textContent === 'Delete this photo?'; ${q("#aqm .aqm-1")}.click(); }, 400); 0`, later(2500, `window.__aqm === true && ${tiles}.length === 4 && ${q("#menuCountOwner")}.textContent === '4 of 5'`)],
  ]);
  // Promos tab (owner, Free shop with 1 promo): full, with the Pro upsell.
  const ptiles = `[...document.querySelectorAll('#promoGrid .mtile')]`;
  check("promo added for the checks", promoUp.ok, String(promoUp.status));
  await page("counter page: promos on Free", Q + "/staff", owner, [
    ["the sidebar opens Promos", `${q("[data-click=go][data-key=promos]")}.click()`, later(2000, `location.hash === '#promos' && ${ptiles}.length === 1 && ${q("#promoCountOwner")}.textContent === '1 of 1'`)],
    ["Free at the limit: the upsell tile, no adding", "0", `/Up to 3 promos with Pro/.test(${q("#promoGrid")}.textContent) && ${q("#promoFile")}.disabled`],
    ["the upsell opens the upgrade modal", `${q("#promoGrid [data-click=openUpgrade]")}.click()`, `${q("#upg")}.open && ${q("#upgKick")}.textContent === 'Promos'`],
    ["a promo with a QR code is refused", `${q("#upg")}.close(); PROMO_LIMIT = 2; ${qrBlob}.then(b => addPromoFiles([new File([b], 'qr.png', { type: 'image/png' })])); 0`,
      later(9000, `/Promo photos can't have QR codes/.test(${q("#promoMsg")}.textContent) && ${ptiles}.length === 1`)],
  ]);
  // A downgrade: 3 promos stored, Free shows 1.
  const k0 = localRows<{ key: string; thumb_key: string }>("select key, thumb_key from promo_photo where workspace_id = ?", shop.workspaceId)[0]!;
  for (const n of [1, 2]) localSql(`insert into promo_photo (id, workspace_id, key, thumb_key, position, width, height, created_at) values ('${"b".repeat(11)}${n}', '${shop.workspaceId.replace(/'/g, "")}', '${k0.key}', '${k0.thumb_key}', ${n}, 1, 1, ${Date.now()})`);
  await page("counter page: promos paused after a downgrade", Q + "/staff#promos", owner, [
    ["the owner sees all 3, 2 paused", "0", later(2500, `${ptiles}.length === 3 && ${q("#promoPaused")}.textContent === '2 promos are paused. Free shows up to 1.' && !${q("#promoPaused")}.classList.contains('hide')`)],
    ["paused promos are marked, delete and arrows still work", "0", `${ptiles}.filter(t => t.classList.contains('paused')).length === 2 && !${q("#promoGrid .mtile [data-click=promoDelete]")}.disabled && !${q("#promoGrid .mtile [data-click=promoLater]")}.disabled`],
    ["no adding while over the limit", "0", `${q("#promoFile")}.disabled`],
  ]);
  localSql(`delete from promo_photo where id like '${"b".repeat(11)}%'`);
  await page("poster", Q + "/qr", owner);
  }
  // ---------- part 4: other shops, sign-up, dashboard, admin ----------
  if (part("4")) {
  // Long words people really type (an email, a name, a counter name) must not make the counter page wider than a phone:
  // a too-wide page scrolls sideways and puts every pop-up off-centre.
  const wideOwner = await devLogin(`browser-wide-${run}@example.com`, B);
  const wide = (await (await site("/api/app/onboard", wideOwner, { method: "POST", body: JSON.stringify({ businessName: "Barangay San Jose Hall Satellite Office" }) })).json()) as { slug: string; workspaceId: string };
  await site("/api/app/invites", wideOwner, { method: "POST", body: JSON.stringify({ workspaceId: wide.workspaceId, email: `maria.dela.cruz.longname-${run}@example.com` }) });
  await site("/q/" + wide.slug + "/api/settings", wideOwner, { method: "POST", body: JSON.stringify({ queueName: "Barangay San Jose Hall · Business Permits and Licensing Window" }) });
  await fetch(B + "/q/" + wide.slug + "/api/join", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "10.7.7.8", "x-captcha-response": "XXXX.DUMMY.TOKEN.XXXX" }, body: JSON.stringify({ name: "Maximilianofrancisco" }) });
  for (const tab of ["team", "queue", "qr", "display", "settings"]) {
    await page(`counter page on a phone: ${tab}`, "/q/" + wide.slug + "/staff#" + tab, wideOwner, [
      ["the page is no wider than the screen", "0", `document.documentElement.scrollWidth <= innerWidth || (document.documentElement.scrollWidth + ' > ' + innerWidth)`],
      ...(tab === "queue" ? [["the long name is on the list", "0", `document.body.innerText.includes("Maximilianofrancisco")`] as [string, string, string]] : []),
    ], false, { w: 390, h: 844 });
  }
  // A shop left with no counter (its setup during onboarding failed, or its only counter was deleted): the owner's
  // Home offers to set one up, and the new counter shows on Home.
  const emptyOwner = await devLogin(`browser-empty-${run}@example.com`, B);
  const empty = (await (await site("/api/app/onboard", emptyOwner, { method: "POST", body: JSON.stringify({ businessName: `Empty Shop ${run}` }) })).json()) as { slug: string; workspaceId: string };
  const emptyMe = (await (await site("/api/app/me", emptyOwner)).json()) as { workspaces: { id: string; queues: { id: string }[] }[] };
  await site("/api/app/queues/" + emptyMe.workspaces[0]!.queues[0]!.id, emptyOwner, { method: "DELETE" });
  await page("no counter: set one up again", "/app#home", emptyOwner, [
    ["Home offers to set up the counter", "0", `!!${q("#setupCtr")}`],
    ["the button makes the counter and Home shows its poster", `${q("#setupCtr")}.click()`, later(4000, `!${q("#setupCtr")} && !!${q("#homeQr")}`)],
  ]);
  check("no counter: the new counter has a new address", !!empty.slug);
  if (invite.link) await page("staff invite", new URL(invite.link).pathname);
  else check("staff invite made", false, JSON.stringify(invite));
  if (checkout.url) {
    await page("test checkout", checkout.url, owner, [["Card declined (test) answers", `${q("#decline")}.click()`, `new Promise(r => setTimeout(() => r(/declined/i.test(${q("#err")}.textContent)), 1500))`]]);
    await page("checking your payment", "/app/billing/done?sub=" + checkout.url.split("/").pop(), owner);
  } else check("test checkout made (PAYMENT_PROVIDER=simulated, PAYMENT_TEST_EVERYONE=1)", false, JSON.stringify(checkout));
  await page("onboarding", "/app", newcomer, [
    ["Continue with Free goes to the shop step", `${q("[data-click=onbStep][data-step='2']")}.click()`, `!${q("#onboard")}.classList.contains('hide')`],
    // D9: six kinds under the name, Other picked.
    ["the kinds of place show, Other picked", "0", `document.querySelectorAll('#kinds .kind').length === 6 && ${q("#kinds [data-kind=other]")}.getAttribute('aria-pressed') === 'true'`],
    ["picking Clinic picks it", `${q("#kinds [data-kind=clinic]")}.click()`, `${q("#kinds [data-kind=clinic]")}.getAttribute('aria-pressed') === 'true' && ${q("#kinds [data-kind=other]")}.getAttribute('aria-pressed') === 'false'`],
    ["the Wi-Fi box opens when ticked (change event)", `${q("#obWifiOn")}.click()`, `!${q("#obWifiBox")}.classList.contains('hide')`],
    ["Wi-Fi password Show/Hide works", `${q("#obPassShow")}.click()`, `${q("#obPass")}.type === 'text'`],
    ["Continue with nothing typed: each problem shows right after its field", `${q("#onboardBtn")}.click()`,
      `${q("#biz")}.nextElementSibling.className === 'fe' && ${q("#obSsid")}.nextElementSibling.className === 'fe' && ${q("#obPass")}.closest('[data-f]').nextElementSibling.className === 'fe' && document.activeElement === ${q("#biz")} && ${q("#onboardMsg")}.textContent === ''`],
    ["typing clears that field's message only", `${q("#biz")}.value = 'A'; ${q("#biz")}.dispatchEvent(new Event('input', { bubbles: true }))`, `document.querySelectorAll('#onboard .fe').length === 2`],
    ["No password: the password's message and star go", `${q("#obOpen")}.click()`, `document.querySelectorAll('#onboard .fe').length === 1 && ${q("#obPassReq")}.classList.contains('hide')`],
  ]);
  await page("dashboard", "/app", owner, [["Billing tab opens", "location.hash = '#billing'", `!${q("#tab-billing")}.classList.contains('hide')`],
    ["the sidebar groups match the counter page", "0", `JSON.stringify([...document.querySelectorAll('#groups .gtitle')].map(e => e.textContent)) === '["Home","Setup","Insights","Settings"]' && !!${q("#groups [data-key=menu]")} && !!${q("#groups [data-key=promos]")}`]]);
  await page("admin", "/admin", admin, [["opens on the Overview, marked in the sidebar", "0",
      later(1500, `!${q("#tab-overview")}.classList.contains('hide') && document.querySelector('.side [aria-current=page]').dataset.tab === 'overview' && ${q("#oShops")}.textContent !== '–'`)],
    ["Reports tab opens from the sidebar", "document.querySelector('.side [data-tab=reports]').click(); 0", later(500, `!${q("#tab-reports")}.classList.contains('hide') && document.querySelector('.side [aria-current=page]').dataset.tab === 'reports'`)],
    ["All shops lists the shops", "location.hash = '#shops'; 0", later(1500, `!!document.querySelector('#shopList tr[data-id]') && ${q("#nShops")}.textContent !== ''`)],
    ["a shop's page opens with All shops still marked", "document.querySelector('#shopList tr[data-id]').click(); 0", later(1500, `!${q("#tab-shop")}.classList.contains('hide') && document.querySelector('.side [aria-current=page]').dataset.tab === 'shops'`)],
    ["sidebar shows who is signed in; top bar has Sign out", "0", `${q("#adminEmail")}.textContent === 'smoke-admin@aqona.test' && ${q("#adminAvatar")}.textContent === 's' && !!${q("#signOutBtn")}`]]);
  // The admin sign-in page: the sign-in form for Aqona's team; a shop owner signed in is told it isn't an admin account.
  await page("admin sign-in", "/admin/login", "", [["shows the admin sign-in form", "0",
    `${q("#title")}.textContent === 'Adminsign in' && ${shown("#stepEmail")} && !${shown("#notAdmin")} && document.title.startsWith('Admin')`]]);
  await page("admin sign-in, shop owner", "/admin/login", owner, [["says this isn't an admin account", "0",
    `${shown("#notAdmin")} && !${shown("#stepEmail")} && ${q("#signedAs")}.textContent.startsWith('browser-')`]]);
  // An admin with no shop who opens the owner dashboard is sent to the admin screen, not shop set-up.
  await page("admin opens /app", "/app", admin, [["lands on /admin", "0", later(2000, "location.pathname === '/admin'")]]);
  // A shop Aqona turned off: the unavailable page (it checks back once a minute). Last here: it closes this part's shop.
  await site(`/api/admin/shops/${shop.workspaceId}/block`, admin, { method: "POST", body: JSON.stringify({ reason: "browser check" }) });
  await page("unavailable", Q);
  await site(`/api/admin/shops/${shop.workspaceId}/unblock`, admin, { method: "POST", body: "{}" });
  }
  // ---------- part 3: Taglish, invites, print kit, windows, food park ----------
  if (part("3")) {
  // Taglish (D2): the owner sets the counter to Taglish; customers see it first and can switch to English.
  const setCounterLang = (language: string) => site(Q + "/api/settings", owner, { method: "POST", body: JSON.stringify({ language }) });
  await setCounterLang("fil");
  await page("TV in Taglish", Q + "/display", "", [["shows Tinatawag na", "0", `${q("[data-t=nowCalling]")}.textContent === 'Tinatawag na' && document.documentElement.lang === 'fil'`]]);
  await page("ticket in Taglish", Q + "/t/" + ticket.id, "", [["shows ka sa pila", "0", `${q("[data-t=placeBottom]")}.textContent === 'ka sa pila' && ${q("#placeO")}.textContent === ''`]]);
  await page("report form in Taglish", Q + "/report", "", [["asks Ano ang problema?", "0", `${q("[data-t=whatsWrong]")}.textContent === 'Ano ang problema?'`]]);
  await page("join page in Taglish", Q, "", [
    ["shows Kumuha ng number", "0", `${q("#joinBtn")}.textContent === 'Kumuha ng number' && document.documentElement.lang === 'fil'`],
    ["EN switches to English and is remembered", `${q(".langbar [data-lang=en]")}.click()`,
      `${q("#joinBtn")}.textContent === 'Take a number' && ${q("[data-t=noApp]")}.textContent === 'No app. No sign-up. No phone number.' && localStorage.getItem('aqonaLang') === 'en'`],
    ["FIL switches back", `${q(".langbar [data-lang=fil]")}.click()`, `${q("#joinBtn")}.textContent === 'Kumuha ng number'`],
  ]);
  // A ticket kept in English on a Taglish counter (e.g. an iPhone Home Screen app, whose storage starts empty):
  // the page opens in the ticket's language, the same as its lock-screen alert.
  await site(Q + "/api/lang/" + ticket.id, "", { method: "POST", body: JSON.stringify({ lang: "en" }) });
  await page("ticket kept in English", Q + "/t/" + ticket.id, "", [["opens in English (its alert's language)",
    "localStorage.removeItem('aqonaLang'); location.reload(); 0", `new Promise(r => setTimeout(() => r(document.documentElement.lang === 'en' && /Take a new number|in line|Your order/.test(document.body.innerText)), 2500))`]]);
  await site(Q + "/api/lang/" + ticket.id, "", { method: "POST", body: JSON.stringify({ lang: "fil" }) });
  // No English left on the Taglish screens (brand and names aside; "Powered by aqona" is the brand line).
  const english = /\b(Take a|ahead of you|in line|Your order|Report this place|Now calling|Preparing|Scan to join|What's wrong|Connecting|Keep this page|Please)\b/;
  for (const [what, path] of [["join page", Q], ["ticket", Q + "/t/" + ticket.id], ["TV", Q + "/display"], ["report form", Q + "/report"]] as const) {
    await page(`no English left: ${what}`, path, "", [["only Taglish on screen",
      "localStorage.setItem('aqonaLang', 'fil'); location.reload(); 0", `new Promise(r => setTimeout(() => { const m = (document.body.innerText + ' ' + document.title).match(${english}); window.__left = m && m[0]; r(!m); }, 2500))`]]);
  }
  await setCounterLang("en");
  // Team: Invite staff opens a pop-up; the invite's link shows in it; Done closes it.
  await page("team invite pop-up", Q + "/staff#team", owner, [
    ["the Invite staff button opens the pop-up", `window.confirm = window.prompt = window.alert = () => { window.__native = 1; }; ${q("#teamInviteBtn")}.click(); 0`,
      later(400, `${q("#invDlg")}.open && document.activeElement === ${q("#teamEmail")} && ${q("#invTitle")}.textContent === 'Invite staff' && getComputedStyle(${q("#teamDone")}).display === 'none'`)],
    ["a bad email shows the error inside the pop-up", `${q("#teamEmail")}.value = 'not-an-email'; ${q("#teamBtn")}.click(); 0`,
      later(1200, `${q("#invDlg")}.open && !!${q("#teamEmail")}.nextElementSibling && ${q("#teamEmail")}.nextElementSibling.className === 'fe'`)],
    ["creating an invite shows its link", `${q("#teamEmail")}.value = 'pop-${run}@example.com'; ${q("#teamBtn")}.click(); 0`,
      later(2000, `${q("#invTitle")}.textContent === 'Invite ready' && ${q("#teamLink")}.value.includes('/invite/') && ${q("#teamDoneText")}.textContent.includes('pop-${run}@example.com') && getComputedStyle(${q("#teamInvite")}).display === 'none' && getComputedStyle(${q("#teamDone")}).display !== 'none'`)],
    ["the new invite is in the list behind", "0", `document.getElementById('teamList').textContent.includes('pop-${run}@example.com')`],
    ["Invite another: hidden once the team is full, else back to an empty form", `(() => { const b = document.querySelector('#teamDone [data-click=openInvite]'); if (!TEAM_FULL) b.click(); return 0; })()`,
      later(300, `TEAM_FULL ? document.querySelector('#teamDone [data-click=openInvite]').classList.contains('aqm-hide') : (${q("#invDlg")}.open && ${q("#teamEmail")}.value === '' && !${q("#teamInvite")}.classList.contains('aqm-hide'))`)],
    ["Close shuts it; no browser pop-ups were used", `document.querySelector('#invDlg .aqm-x').click(); 0`, later(300, `!${q("#invDlg")}.open && !window.__native`)],
  ]);
  // Print kit (D8): one size at a time (A4 first), each drawn when picked; the files download at their exact sizes.
  {
    const dl = mkdtempSync(join(tmpdir(), "aqona-dl-"));
    await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dl });
    const p = await open(Q + "/qr", owner, { w: 1280, h: 900 });
    await sleep(2000);
    const inked = (d: string) => `(c => { if (!c.width) return false; const x = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < x.length; i += 4) if (x[i] < 120 && x[i + 1] < 120) return true; return false; })(document.querySelector('[data-design=${d}] canvas'))`;
    const onlyShown = (d: string) => `[...document.querySelectorAll('[data-design]')].every(c => c.classList.contains('hide') === (c.dataset.design !== '${d}'))`;
    check("print kit: opens on the A4 poster alone, drawn", (await p.evalIn(`${onlyShown("a4")} && ${inked("a4")} && !document.querySelector('.printbtn').classList.contains('hide')`)) === true);
    for (const d of ["standee", "tarp", "sticker"]) {
      await p.evalIn(`document.querySelector('[data-click=setDesign][data-v=${d}]').click(); 0`);
      await sleep(400);
      check(`print kit: picking ${d} shows it alone, drawn`, (await p.evalIn(`${onlyShown(d)} && ${inked(d)} && document.querySelector('[data-click=setDesign][data-v=${d}]').getAttribute('aria-pressed') === 'true'`)) === true);
    }
    check("print kit: Print the A4 poster hides on other sizes", (await p.evalIn(`document.querySelector('.printbtn').classList.contains('hide')`)) === true);
    await p.evalIn(`document.querySelector('[data-click=setDesign][data-v=a4]').click(); 0`);
    await sleep(400);
    const sig = `document.querySelector('[data-design=a4] canvas').toDataURL()`;
    const before = await p.evalIn(sig);
    await p.evalIn(`document.querySelector('[data-click=setLang][data-v=fil]').click(); 0`);
    await sleep(700);
    check("print kit: switching the words redraws the preview", (await p.evalIn(sig)) !== before);
    await p.evalIn(`(() => { const i = document.getElementById('extra'); i.value = 'W'.repeat(50); i.dispatchEvent(new Event('input', { bubbles: true })); return 0; })()`);
    await sleep(700);
    const margin = `(() => { const c = document.querySelector('[data-design=a4] canvas'), w = c.width, x0 = Math.floor(w * 0.95); const d = c.getContext('2d').getImageData(x0, 0, w - x0, c.height).data; for (let i = 0; i < d.length; i += 4) if (d[i] < 250 || d[i + 1] < 250 || d[i + 2] < 250) return false; return true; })()`;
    check("print kit: a 50-character extra line stays inside the A4 page", (await p.evalIn(margin)) === true);
    const waitFile = async (name: string) => { for (let i = 0; i < 60 && !existsSync(join(dl, name)); i++) await sleep(250); return existsSync(join(dl, name)) ? readFileSync(join(dl, name)) : null; };
    await p.evalIn(`document.querySelector('[data-design=a4] [data-kind=pdf]').click(); 0`);
    const pdf = await waitFile(`aqona-${shop.slug}-a4.pdf`);
    const pdfText = pdf ? pdf.toString("latin1") : "";
    check("print kit: A4 PDF downloads at A4 size", pdfText.startsWith("%PDF-1.4") && pdfText.includes("/MediaBox [0 0 595.28 841.89]") && pdfText.includes("/Width 2480") && pdfText.trimEnd().endsWith("%%EOF"), String(pdf?.length));
    await p.evalIn(`document.querySelector('[data-design=sticker] [data-kind=png]').click(); 0`);
    const png = await waitFile(`aqona-${shop.slug}-sticker.png`);
    check("print kit: sticker PNG downloads at 1200 × 1200", !!png && png.readUInt32BE(16) === 1200 && png.readUInt32BE(20) === 1200, png ? `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}` : "no file");
    for (const d of ["a4", "tarp"]) await p.evalIn(`document.querySelector('[data-design=${d}] [data-kind=png]').click(); 0`);
    const pngs = { a4: await waitFile(`aqona-${shop.slug}-a4.png`), tarp: await waitFile(`aqona-${shop.slug}-tarp.png`), sticker: png };
    const all = [...p.problems(), ...((await p.evalIn("window.__csp")) as string[]).map((c) => "blocked: " + c)];
    check("print kit: no script errors or blocked scripts", all.length === 0, all.join(" | "));
    await p.close();
    // The printed QR must scan to the exact join address: decode each file with the counter page's own QR reader.
    const reader = await open(Q + "/staff", owner);
    for (const [d, file] of Object.entries(pngs)) {
      const got = file ? await reader.evalIn(`(async () => { const lib = await loadQrLib(); const bytes = Uint8Array.from(atob(${JSON.stringify(file.toString("base64"))}), c => c.charCodeAt(0));
        try { return await new lib.Html5Qrcode('qrScanBox', qrScanConfig(lib)).scanFile(new File([bytes], 'kit.png', { type: 'image/png' }), false); } catch (e) { return 'no code: ' + e; } })()`) : "no file";
      check(`print kit: the ${d} file's QR scans to the join address`, got === B + Q, String(got));
    }
    await reader.close();
    rmSync(dl, { recursive: true, force: true });
  }
  // Serving windows (Pro): on the bare shop, two windows, one with HTML characters in its name.
  const W = "/q/" + bare.slug;
  localSql(`insert into "plan_period" (id, workspace_id, plan, cycle, starts_at, ends_at, amount_php, method, recorded_by, created_at) ` +
    `values (lower(hex(randomblob(16))), '${bare.workspaceId}', 'pro', 'custom', ${Date.now() - 60_000}, ${Date.now() + 86_400_000}, 0, 'comp', 'browser-check', ${Date.now()})`);
  const winSaved = await site(W + "/api/windows", bareOwner, { method: "POST", body: JSON.stringify({ windows: [{ name: "<b>Room</b> 1" }, { name: "Room 2" }] }) });
  check("windows: saved on the Pro shop", winSaved.ok, String(winSaved.status));
  const wTicket = (await (await fetch(B + W + "/api/join", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "10.7.7.8", "x-captcha-response": "XXXX.DUMMY.TOKEN.XXXX" }, body: "{}" })).json()) as { id: string };
  await page("counter page: windows", W + "/staff", bareOwner, [
    ["This device shows, no window picked yet", "0", later(1500, `${shown("#winBtn")} && ${q("#winName")}.textContent === 'Pick one'`)],
    ["Notify asks which window first", `[...document.querySelectorAll('#list button')].find(b => /Notify/.test(b.textContent)).click(); 0`, later(300, `${q("#winDlg")}.open && document.querySelectorAll('#winList button').length === 2`)],
    ["the name shows as text, not HTML", "0", `${q("#winList button")}.textContent.startsWith('<b>Room</b> 1')`],
    ["picking Room 2 saves it and notifies there", `[...document.querySelectorAll('#winList button')][1].click(); 0`,
      later(1500, `!${q("#winDlg")}.open && ${q("#winName")}.textContent === 'Room 2' && /Notified · Room 2|Ringing · Room 2/.test(${q("#list")}.textContent)`)],
    ["Send to… offers only the other window", `${q("#list [data-click=sendTo]")}.click(); 0`, later(300, `${q("#winDlg")}.open && document.querySelectorAll('#winList button').length === 1`)],
    ["sending moves the customer", `${q("#winList button")}.click(); 0`, later(1500, `/· <b>Room<\\/b> 1/.test(${q("#list")}.textContent)`)],
    ["a refused Send to… keeps this device's window and asks where to send", `window.__mine = MY_WIN; act('buzz', ${q("#list [data-click=sendTo]")}.dataset.id, null, 'nope00000000'); 0`,
      later(1500, `MY_WIN === window.__mine && ${q("#winDlg")}.open && ${q("#winTitle")}.textContent.startsWith('Send #')`)],
    ["a screen with an old window list refreshes when Notify is refused", `${q("#winDlg")}.close(); setMyWindow(''); state.activeWindows = state.activeWindows.slice(0, 1); render(state); [...document.querySelectorAll('#list button')].find(b => /Notify/.test(b.textContent)).click(); 0`,
      later(2000, `${q("#winDlg")}.open && document.querySelectorAll('#winList button').length === 2`)],
    ["a device whose window was removed is asked to pick again", `${q("#winDlg")}.close(); setMyWindow('gone00000000'); [...document.querySelectorAll('#list button')].find(b => /Notify/.test(b.textContent)).click(); 0`,
      later(800, `${q("#winDlg")}.open && ${q("#winNote")}.textContent === 'Pick your window again.' && MY_WIN === ''`)],
    ["close the picker", `${q("#winDlg")}.close(); 0`, `!${q("#winDlg")}.open`],
    ["kiosk mode has its own Change window button", "go('kiosk'); 0", later(500, `document.body.classList.contains('kiosk') && ${shown("#kWinBtn")}`)],
    ["it changes this device's window and the kiosk name", `${q("#kWinBtn")}.click(); [...document.querySelectorAll('#winList button')][1].click(); 0`,
      later(800, `MY_WIN === state.activeWindows[1].id && ${q("#kName")}.textContent.endsWith(' · Room 2')`)],
    ["leave kiosk", "exitKiosk(); 0", "!document.body.classList.contains('kiosk')"],
    ["Settings lists the windows with their buttons", `${q("[data-click=go][data-key=settings]")}.click()`, later(500, `document.querySelectorAll('#winRows [data-click=renameWindow]').length === 2 && ${q("#winRows")}.textContent.includes('<b>Room</b> 1')`)],
  ]);
  await page("ticket: called to a window", W + "/t/" + wTicket.id, "", [
    ["says which window, as text", "setLang('en'); 0", later(800, `${shown("#readyView")} && ${q("#readySub")}.textContent === 'Go to <b>Room</b> 1.'`)],
    ["in Taglish too", `applyView({ status: 'buzzing', place: null, waitMin: null, claimLeftMs: 240000, windowName: 'Room 2' }); setLang('fil'); 0`, later(300, `${q("#readySub")}.textContent === 'Pumunta sa Room 2.'`)],
    ["no window: today's words", `setLang('en'); applyView({ status: 'buzzing', place: null, waitMin: null, claimLeftMs: 240000, windowName: null }); 0`, later(300, `${q("#readySub")}.textContent === 'Come to the counter.'`)],    // This place's kind is Other, so the headline uses turn words, not "order" words.
    ["not a shop: the headline says it's your turn", "setLang('en'); 0", later(1200, `${q("#readyHead")}.textContent === "It's your turn."`)],
    ["…and in Taglish", "setLang('fil'); 0", later(1200, `${q("#readyHead")}.textContent === 'Ikaw na!'`)],
    ["back to English", "setLang('en'); 0", "true"],
  ]);
  await page("TV: windows", W + "/display", "", [
    ["shows the window next to the number, as text", "0", later(1500, `/<b>Room<\\/b> 1/.test(${q("#calling")}.textContent) && !${q("#calling")}.querySelector('b')`)],
    ["the top line says to go where it says", "0", `${q("#comeCounter")}.textContent === 'Go where it says next to your number'`],
  ]);
  // Food park (Max): made in the owner's tab; another shop accepts the invite; customers see both and pick one.
  const parkOwner = await devLogin(`browser-park-${run}@example.com`, B);
  const parkShop = (await (await site("/api/app/onboard", parkOwner, { method: "POST", body: JSON.stringify({ businessName: `Park Grill ${run}` }) })).json()) as { slug: string; workspaceId: string };
  const PS = "/q/" + parkShop.slug;
  const phone = { w: 390, h: 844 }, fitsPhone = "document.documentElement.scrollWidth <= innerWidth";
  await page("food park tab on Free", PS + "/staff#park", parkOwner, [
    ["says it comes with Max", "0", later(1500, `/Comes with Max/.test(${q("#parkBody")}.textContent)`)],
    ["See Max opens the Max box", `${q("#parkBody [data-key=max]")}.click(); 0`, `${q("#upg")}.open && ${q("#upgPlan")}.textContent === 'Max'`],
  ]);
  localSql(`insert into "plan_period" (id, workspace_id, plan, cycle, starts_at, ends_at, amount_php, method, recorded_by, created_at) ` +
    `values (lower(hex(randomblob(16))), '${parkShop.workspaceId}', 'max', 'custom', ${Date.now() - 60_000}, ${Date.now() + 86_400_000}, 0, 'comp', 'browser-check', ${Date.now()})`);
  await page("food park tab: make it", PS + "/staff#park", parkOwner, [
    ["the button asks for a name", `${q("[data-click=editPark]")}.click(); 0`, later(500, `!!document.querySelector('dialog[open] input')`)],
    ["it's made, with its address and invite link", `(() => { const d = document.querySelector('dialog[open]'); const f = d.querySelector('input'); f.value = '<b>River</b> Park ${run}'; f.dispatchEvent(new Event('input', { bubbles: true })); d.querySelector('.aqm-1').click(); })(); 0`,
      later(2000, `!document.querySelector('dialog[open]') && /<b>River<\\/b> Park/.test(${q("#parkBody")}.textContent) && !!${q("[data-click=copyParkInvite]")} && ${q("#parkBody a")}.href.includes('/p/')`)],
    ["the owner adds their own counter", `${q("[data-click=addParkCounter]")}.click(); 0`, later(2000, `document.querySelectorAll('[data-click=removeStall]').length === 1`)],
    ["the tab fits a phone", "0", fitsPhone],
  ], false, phone);
  const parkInfo = (await (await site("/api/app/park?workspaceId=" + parkShop.workspaceId, parkOwner)).json()) as { park: { url: string; inviteLink: string } };
  const invitePath = new URL(parkInfo.park.inviteLink).pathname, parkPath = new URL(parkInfo.park.url).pathname;
  // The print kit opened from the Food park page: the park's name and words, and a QR that scans to the park's address.
  {
    const dl = mkdtempSync(join(tmpdir(), "aqona-park-"));
    await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dl });
    const kit = await open(PS + "/qr#park", parkOwner, { w: 1280, h: 900 });
    await sleep(2000);
    check("park print kit: opens on the park, with its name", (await kit.evalIn(`document.querySelector('[data-v=park]').getAttribute('aria-pressed') === 'true' && ${q("#grpCtl")}.classList.contains('hide') && ${q("#pickBtn")}.classList.contains('hide')`)) === true);
    const slug = parkPath.slice(3), file = join(dl, `aqona-${slug}-a4.png`);
    await kit.evalIn(`document.querySelector('[data-design=a4] [data-kind=png]').click(); 0`);
    for (let i = 0; i < 60 && !existsSync(file); i++) await sleep(250);
    const reader = await open(PS + "/staff", parkOwner);
    const got = existsSync(file) ? await reader.evalIn(`(async () => { const lib = await loadQrLib(); const bytes = Uint8Array.from(atob(${JSON.stringify(readFileSync(file).toString("base64"))}), c => c.charCodeAt(0));
      try { return await new lib.Html5Qrcode('qrScanBox', qrScanConfig(lib)).scanFile(new File([bytes], 'kit.png', { type: 'image/png' }), false); } catch (e) { return 'no code: ' + e; } })()`) : "no file";
    check("park print kit: the A4 file's QR scans to the park's address", got === B + parkPath, String(got));
    await kit.evalIn(`document.querySelector('[data-v=counter]').click(); 0`);
    // This tab is behind the reader's, where Chrome runs timers once a second: look for up to 5 s.
    let back = false;
    for (let n = 0; n < 5 && !back; n++) { await sleep(1000); back = (await kit.evalIn(`!${q("#grpCtl")}.classList.contains('hide') && document.querySelector('[data-v=counter]').getAttribute('aria-pressed') === 'true'`)) === true; }
    check("park print kit: back to this counter", back);
    const bad = [...kit.problems(), ...((await kit.evalIn("window.__csp")) as string[])];
    check("park print kit: no script errors or blocked scripts", bad.length === 0, bad.join(" | "));
    await reader.close(); await kit.close();
    rmSync(dl, { recursive: true, force: true });
  }
  await page("food park invite, signed out", invitePath, "", [["asks to sign in, then comes back", "0", `${q("#actions a.btn")}.getAttribute('href') === '/login?next=' + encodeURIComponent(location.pathname)`]], false, phone);
  await page("food park invite", invitePath, bareOwner, [
    ["names the park as text and picks the counter", "0", `${q("#lead b")}.textContent.startsWith('<b>River</b> Park') && !!${q("input[name=counter]:checked")}`],
    ["joining says it's listed", `${q("[data-click=join]")}.click(); 0`, later(1500, `${q("#title")}.textContent === "You're listed."`)],
    ["it fits a phone", "0", fitsPhone],
  ], false, phone);
  await page("food park: the customers' list", parkPath, "", [
    ["shows both stalls and Pick a stall", "0", `document.querySelectorAll('a.line').length === 2 && ${q("#title")}.textContent === 'Pick a stall' && ${q("#place")}.textContent.startsWith('<b>River</b>')`],
    ["in Taglish too", "setLang('fil'); 0", `${q("#title")}.textContent === 'Pumili ng stall'`],
    ["it fits a phone", "setLang('en'); 0", fitsPhone],
    ["tapping a stall opens its own page", `document.querySelectorAll('a.line')[1].click(); 0`, later(2500, `location.pathname === '${W}' && !!${q("#joinBtn")}`)],
  ], false, phone);
  await page("Settings: leave the food park", W + "/staff#settings", bareOwner, [
    ["says where the counter is listed", "0", later(1500, `${shown("#parkIn")} && /Listed in <b>River/.test(${q("#parkInRows")}.textContent)`)],
    ["leaving takes it off", `${q("[data-click=leavePark]")}.click(); setTimeout(() => document.querySelector('dialog[open] .aqm-1').click(), 400); 0`, later(2500, `!${shown("#parkIn")}`)],
  ]);
  }
} finally {
  ws.close();
  await new Promise((r) => { chrome.once("exit", r); chrome.kill(); });
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
process.exit(fails ? 1 : 0);
