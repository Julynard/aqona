// Local load test: many phones waiting on a few counters, staff calling numbers, and how long it takes until every
// waiting phone has its update. Run against `npm run dev` only, never the live site (it would use up the free
// plan's daily requests and disturb real shops).
//   node scripts/load-test.ts [--counters 2] [--phones 500] [--actions 20] [base]
// Each phone joins with its own made-up address (CF-Connecting-IP) so the per-address limits don't stop the test.
import { request } from "node:http";
import type { Socket } from "node:net";
import { devLogin } from "./dev-login.ts";

const arg = (name: string, d: number) => { const i = process.argv.indexOf("--" + name); return i > 0 ? Number(process.argv[i + 1]) : d; };
const COUNTERS = arg("counters", 2), PHONES = Math.min(arg("phones", 500), 999), ACTIONS = arg("actions", 20);
const B = process.argv.slice(2).find((a) => a.startsWith("http")) ?? "http://127.0.0.1:8787";
const run = Date.now().toString(36);
let ipN = 0;
const fakeIp = () => { ipN++; return `10.${(ipN >> 16) & 255}.${(ipN >> 8) & 255}.${ipN & 255}`; };
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? 0; };

/** A live connection (a phone, or a staff screen with its `cookie`). Only reads what the server sends (unmasked text frames); counts messages and bytes. */
function phone(path: string, cookie = ""): Promise<{ got: () => number; bytes: () => number; close: () => void }> {
  return new Promise((resolve, reject) => {
    const u = new URL(B + path);
    const req = request({ host: u.hostname, port: u.port, path: u.pathname, headers: {
      Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": Buffer.from(String(Math.random())).toString("base64"), "CF-Connecting-IP": fakeIp(),
      ...(cookie ? { Cookie: cookie, Origin: B } : {}),
    } });
    req.on("upgrade", (_res, sock: Socket, head: Buffer) => {
      let n = 0, size = 0, buf = Buffer.alloc(0);
      const read = (d: Buffer) => {
        size += d.length;
        buf = Buffer.concat([buf, d]);
        for (;;) {
          if (buf.length < 2) return;
          let len = buf[1]! & 127, off = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
          else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
          if (buf.length < off + len) return;
          if ((buf[0]! & 15) === 1) n++;
          buf = buf.subarray(off + len);
        }
      };
      sock.on("data", read);
      if (head.length) read(head); // the first message can arrive together with the upgrade answer
      sock.on("error", () => {});
      resolve({ got: () => n, bytes: () => size, close: () => sock.destroy() });
    });
    req.on("response", (r) => reject(new Error("no upgrade: " + r.statusCode)));
    req.on("error", reject);
    req.end();
  });
}

async function counter(i: number) {
  const owner = await devLogin(`load-${run}-${i}@example.com`, B);
  const shop = (await (await fetch(B + "/api/app/onboard", { method: "POST", headers: { "Content-Type": "application/json", Origin: B, Cookie: owner },
    body: JSON.stringify({ businessName: `Load ${run} ${i}` }) })).json()) as { slug: string };
  const Q = "/q/" + shop.slug;
  let t = performance.now();
  const ids: string[] = [];
  const refused = new Map<string, number>();
  for (let k = 0; k < PHONES; k += 50) {
    const batch = await Promise.all(Array.from({ length: Math.min(50, PHONES - k) }, () => fetch(B + Q + "/api/join", { method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": fakeIp(), "x-captcha-response": "XXXX.DUMMY.TOKEN.XXXX" }, body: "{}" })
      .then(async (r) => ({ status: r.status, ...((await r.json().catch(() => ({}))) as { id?: string; error?: string }) }))));
    for (const b of batch) if (b.id) ids.push(b.id); else refused.set(`${b.status} ${b.error ?? ""}`, (refused.get(`${b.status} ${b.error ?? ""}`) ?? 0) + 1);
  }
  const joinMs = performance.now() - t;
  // One staff screen is open while every phone connects at once, as after a deploy: what it's sent is mobile data.
  const staff = await phone(Q + "/ws/staff", owner);
  await new Promise((r) => setTimeout(r, 300));
  const before = { n: staff.got(), b: staff.bytes() };
  t = performance.now();
  const phones = [];
  for (let k = 0; k < ids.length; k += 100) phones.push(...await Promise.all(ids.slice(k, k + 100).map((id) => phone(Q + "/ws/t/" + id))));
  const connectMs = performance.now() - t;
  await new Promise((r) => setTimeout(r, 2000));
  const staffGot = { n: staff.got() - before.n, mb: (staff.bytes() - before.b) / 1e6 };
  staff.close();
  return { Q, owner, ids, phones, joinMs, connectMs, refused, staffGot };
}

console.log(`Load test: ${COUNTERS} counter(s) × ${PHONES} phones, ${ACTIONS} staff actions each, against ${B}`);
const cs = [];
for (let i = 0; i < COUNTERS; i++) cs.push(await counter(i));
for (const [i, c] of cs.entries()) console.log(`counter ${i + 1}: ${c.ids.length} joined in ${(c.joinMs / 1000).toFixed(1)} s, ${c.phones.length} connected in ${(c.connectMs / 1000).toFixed(1)} s` +
  `; the staff screen got ${c.staffGot.n} updates (${c.staffGot.mb.toFixed(1)} MB) meanwhile` +
  (c.refused.size ? ` (refused: ${[...c.refused].map(([k, n]) => `${n}× ${k}`).join(", ")})` : ""));
await new Promise((r) => setTimeout(r, 2000)); // let the first status messages arrive

// Staff call and finish numbers on every counter at the same time; measure until every phone on that counter has
// the update (each action sends every connected phone its new place).
const times: number[] = [];
for (let a = 0; a < ACTIONS; a++) {
  await Promise.all(cs.map(async (c) => {
    const id = c.ids[Math.floor(a / 2)]!, action = a % 2 ? "done" : "buzz";
    const before = c.phones.map((p) => p.got());
    const t = performance.now();
    await fetch(B + c.Q + "/api/" + action + "/" + id, { method: "POST", headers: { Origin: B, Cookie: c.owner } });
    while (c.phones.some((p, k) => p.got() <= before[k]!)) {
      if (performance.now() - t > 15000) { console.log(`  ${action} #${a}: not every phone updated within 15 s`); break; }
      await new Promise((r) => setTimeout(r, 2));
    }
    times.push(performance.now() - t);
  }));
}
console.log(`staff action → every phone updated: median ${pct(times, 50).toFixed(0)} ms, 95% ${pct(times, 95).toFixed(0)} ms, worst ${Math.max(...times).toFixed(0)} ms (${times.length} actions)`);
for (const c of cs) c.phones.forEach((p) => p.close());
process.exit(0);
