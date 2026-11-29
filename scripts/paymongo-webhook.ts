// Registers Aqona's PayMongo webhook for a public address (local testing: a cloudflared tunnel URL; live: the site).
//   node scripts/paymongo-webhook.ts https://<public address>            -> saves the signing secret in .dev.vars
//   node scripts/paymongo-webhook.ts https://<public address> --print    -> prints it instead (for `wrangler secret put`)
// Reads PAYMONGO_SECRET_KEY from the environment or .dev.vars. Never prints the secret key.

import { existsSync, readFileSync, writeFileSync } from "node:fs";

const EVENTS = [
  "subscription.invoice.paid", "subscription.invoice.payment_failed", "subscription.invoice.created", "subscription.invoice.finalized",
  "subscription.past_due", "subscription.unpaid", "subscription.updated",
];

const base = process.argv[2]?.replace(/\/$/, "");
const print = process.argv.includes("--print");
if (!base || !/^https:\/\//.test(base)) { console.error("Usage: node scripts/paymongo-webhook.ts https://<public address> [--print]"); process.exit(1); }

const vars = existsSync(".dev.vars") ? readFileSync(".dev.vars", "utf8") : "";
const fromFile = (name: string): string | undefined => vars.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1]?.trim();
const key = process.env.PAYMONGO_SECRET_KEY ?? fromFile("PAYMONGO_SECRET_KEY");
if (!key?.startsWith("sk_")) { console.error("No PAYMONGO_SECRET_KEY (environment or .dev.vars)."); process.exit(1); }

const url = base + "/api/billing/webhook/paymongo";
const auth = { Authorization: "Basic " + Buffer.from(key + ":").toString("base64"), "Content-Type": "application/json" };
const list = (await (await fetch("https://api.paymongo.com/v1/webhooks", { headers: auth })).json()) as { data?: { id: string; attributes: { url: string; status: string } }[] };
const same = list.data?.find((w) => w.attributes.url === url && w.attributes.status === "enabled");
if (same) { console.log(`A webhook for ${url} already exists (${same.id}). Its secret was shown when it was made; disable it in the PayMongo dashboard to make a new one.`); process.exit(0); }

const r = await fetch("https://api.paymongo.com/v1/webhooks", { method: "POST", headers: auth, body: JSON.stringify({ data: { attributes: { url, events: EVENTS } } }) });
const body = (await r.json()) as { data?: { id: string; attributes: { secret_key: string } }; errors?: { detail: string }[] };
if (!r.ok || !body.data) { console.error("PayMongo refused:", r.status, body.errors?.map((e) => e.detail).join("; ")); process.exit(1); }
const secret = body.data.attributes.secret_key;
console.log(`Webhook ${body.data.id} sends ${EVENTS.length} kinds of events to ${url}`);
if (print) console.log(`Signing secret (put it in a Worker secret: npx wrangler secret put PAYMONGO_WEBHOOK_SECRET):\n${secret}`);
else {
  writeFileSync(".dev.vars", /^PAYMONGO_WEBHOOK_SECRET=.*$/m.test(vars) ? vars.replace(/^PAYMONGO_WEBHOOK_SECRET=.*$/m, `PAYMONGO_WEBHOOK_SECRET=${secret}`) : vars.replace(/\n?$/, `\nPAYMONGO_WEBHOOK_SECRET=${secret}\n`));
  console.log("Signing secret saved to .dev.vars as PAYMONGO_WEBHOOK_SECRET. Restart npm run dev.");
}
