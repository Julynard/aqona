// The dev server's own local D1 file, opened directly. Local testing only (dev-login, smoke, browser-check): starting
// `wrangler d1 execute` for each query takes seconds of CPU, and the checks make dozens of them.
import { DatabaseSync } from "node:sqlite";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const DIR = join(import.meta.dirname, "../.wrangler/state/v3/d1/miniflare-D1DatabaseObject");

// An older database can be left in the same folder (the database id changed once): the one with the most migrations is live.
function findDb(): string {
  let best = "", most = 0;
  for (const f of readdirSync(DIR).filter((x) => x.endsWith(".sqlite") && x !== "metadata.sqlite")) {
    const db = new DatabaseSync(join(DIR, f), { readOnly: true });
    try {
      const n = db.prepare("select 1 as x from sqlite_master where name = 'd1_migrations'").get() ? Number(db.prepare("select count(*) as n from d1_migrations").get()!.n) : 0;
      if (n > most) { most = n; best = f; }
    } finally { db.close(); }
  }
  if (!best) throw new Error("no local database: run `npm run db:migrate:local`");
  return join(DIR, best);
}
let file = "";
const openDb = (): DatabaseSync => new DatabaseSync(file ||= findDb(), { timeout: 10_000 }); // waits its turn when the server is writing

/** Runs one or more statements. */
export function localExec(sql: string): void {
  const db = openDb();
  try { db.exec(sql); } finally { db.close(); }
}
/** The rows of one query. */
export function localRows<T>(sql: string, ...args: (string | number)[]): T[] {
  const db = openDb();
  try { return db.prepare(sql).all(...args) as T[]; } finally { db.close(); }
}
