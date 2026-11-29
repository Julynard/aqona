// /healthz: one address an uptime monitor can call. It checks the accounts database (D1) and that a
// queue object (Durable Object) starts and reads its storage. It uses its own object ("healthz"), never a
// shop's queue, and reveals nothing about shops. 200 = everything works, 503 = something is down.

/** Name of the queue object the health check uses. Real queues are named by UUID, so it can't clash. */
export const HEALTH_OBJECT = "healthz";

export interface HealthDeps {
  db: { prepare(sql: string): { first<T>(): Promise<T | null> } };
  queue: { idFromName(name: string): DurableObjectId; get(id: DurableObjectId): { fetch(input: string): Promise<Response> } };
}

export interface Health { ok: boolean; db: boolean; queue: boolean }

const failed = (what: string, e: unknown): false => {
  console.log(`healthz: ${what} failed: ${e instanceof Error ? e.message : String(e)}`);
  return false;
};

export async function checkHealth({ db, queue }: HealthDeps): Promise<Health> {
  const [dbOk, queueOk] = await Promise.all([
    db.prepare("SELECT 1 AS ok").first<{ ok: number }>().then((r) => r?.ok === 1, (e) => failed("database", e)),
    queue.get(queue.idFromName(HEALTH_OBJECT)).fetch("https://queue/internal/health")
      .then(async (r) => r.ok && (await r.text()) === "1", (e) => failed("queue object", e)),
  ]);
  return { ok: dbOk && queueOk, db: dbOk, queue: queueOk };
}

export function healthResponse(h: Health): Response {
  return new Response(JSON.stringify(h), {
    status: h.ok ? 200 : 503,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}
