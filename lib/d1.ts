// Cloudflare REST access keeps the Next.js application hosted on Vercel.
export type D1Statement = { sql: string; params?: (string | number | null)[] };
type D1Result = { success: boolean; results?: Record<string, unknown>[]; error?: string; meta?: { rows_read?: number; rows_written?: number } };

let usage = { queries: 0, rowsRead: 0, rowsWritten: 0, since: Date.now() };

export function useD1() {
  const backend = process.env.STORAGE_BACKEND;
  if (backend && backend !== "redis" && backend !== "d1") throw new Error("Unsupported STORAGE_BACKEND.");
  return backend === "d1";
}

export async function d1Query(statements: D1Statement[]): Promise<D1Result[]> {
  if (!statements.length) return [];
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const database = process.env.CLOUDFLARE_D1_DATABASE_ID;
  const token = process.env.CLOUDFLARE_D1_API_TOKEN;
  if (!account || !database || !token) throw new Error("D1 connection is incomplete; storage was not changed.");
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/d1/database/${encodeURIComponent(database)}/query`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(statements.length === 1 ? statements[0] : { batch: statements }),
    cache: "no-store", signal: AbortSignal.timeout(20000)
  });
  // Do not expose provider response bodies (SQL and stored data can be included).
  const body = await response.json().catch(() => null) as { success?: boolean; result?: D1Result[]; errors?: { message?: string }[] } | null;
  if (!response.ok || !body?.success || !Array.isArray(body.result) || body.result.length !== statements.length || body.result.some(result => !result.success)) {
    const messages = [...(Array.isArray(body?.errors) ? body.errors : []).map(error => error.message ?? ""), ...(Array.isArray(body?.result) ? body.result : []).map(result => result.error ?? "")].join(" ");
    if (/exceeded.*(?:daily|free|read|write|storage|size).*limit|(?:daily|free|read|write|storage|size).*limit.*(?:exceeded|reached)|exceeded.*(?:rows (?:read|written)|D1.*maximum)|database or disk is full/i.test(messages)) {
      throw new Error("D1 quota exceeded; check Cloudflare usage and wait for quota recovery.");
    }
    throw new Error(`D1 storage request failed (HTTP ${response.status}); please check connection and usage in Cloudflare.`);
  }
  if (process.env.D1_USAGE_LOGGING === "true") {
    for (const result of body.result) {
      usage.queries++;
      usage.rowsRead += result.meta?.rows_read ?? 0;
      usage.rowsWritten += result.meta?.rows_written ?? 0;
    }
    if (Date.now() - usage.since >= 60000) {
      // Per-worker sample, not an account-wide daily quota counter. No data/SQL/tokens.
      console.info(JSON.stringify({ type: "d1-usage-sample", ...usage }));
      usage = { queries: 0, rowsRead: 0, rowsWritten: 0, since: Date.now() };
    }
  }
  return body.result;
}

export function d1Put(key: string, value: unknown): D1Statement {
  return { sql: "INSERT INTO app_kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params: [key, JSON.stringify(value)] };
}

export async function d1ReadMany<T>(keys: string[]): Promise<(T | null)[]> {
  const values = new Map<string, T>();
  // Stay under D1's 100 bound parameters per statement.
  for (let i = 0; i < keys.length; i += 90) {
    const chunk = keys.slice(i, i + 90);
    const [result] = await d1Query([{ sql: `SELECT key, value FROM app_kv WHERE key IN (${chunk.map(() => "?").join(",")})`, params: chunk }]);
    for (const row of result.results ?? []) values.set(String(row.key), JSON.parse(String(row.value)) as T);
  }
  return keys.map(key => values.get(key) ?? null);
}

export async function d1Read<T>(key: string): Promise<T | null> {
  return (await d1ReadMany<T>([key]))[0];
}

export async function d1RequireConfig<T>(key: string): Promise<T> {
  const [ready, value] = await d1ReadMany<unknown>(["migration:ready", key]);
  if (ready !== true || value === null) throw new Error("D1 migration is not complete; existing calendar settings have not been replaced.");
  return value as T;
}

export async function d1WriteConfig(key: string, value: unknown) {
  await d1RequireConfig(key);
  await d1Query([d1Put(key, value)]);
}

export function d1LogStatements(logs: unknown[]): D1Statement[] {
  if (!logs.length) return [];
  return [
    ...logs.map(log => ({ sql: "INSERT INTO sync_logs (value) VALUES (?)", params: [JSON.stringify(log)] })),
    { sql: "DELETE FROM sync_logs WHERE sequence NOT IN (SELECT sequence FROM sync_logs ORDER BY sequence DESC LIMIT 100)" }
  ];
}

export async function d1AcquireLock(token: string): Promise<boolean> {
  const [result] = await d1Query([{
    sql: "INSERT INTO sync_locks (key, token, expires_at) VALUES ('sync', ?, unixepoch() + 300) ON CONFLICT(key) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at WHERE sync_locks.expires_at <= unixepoch() RETURNING token",
    params: [token]
  }]);
  return result.results?.[0]?.token === token;
}

export async function d1ReleaseLock(token: string) {
  await d1Query([{ sql: "DELETE FROM sync_locks WHERE key = 'sync' AND token = ?", params: [token] }]);
}

// Import only into a fresh database. A SQL uniqueness constraint also prevents
// two migration attempts from overwriting one another.
export async function importD1Backup(backup: { records: Record<string, unknown>; logs: unknown[] }) {
  const feeds = backup.records.feeds;
  const email = backup.records["email-to-notion-config"] as Record<string, unknown> | undefined;
  if (!Array.isArray(feeds) || !feeds.length || !email || !Array.isArray(email.mappings)) throw new Error("A complete, nonempty configuration backup is required.");
  const ids = new Set<string>();
  for (const feed of feeds) {
    if (!feed || typeof feed.id !== "string" || !feed.id || ids.has(feed.id) || typeof feed.databaseId !== "string" || !feed.databaseId || typeof feed.calendarUrl !== "string" || !feed.calendarUrl.endsWith(`/api/calendar-feed/${feed.id}.ics`)) throw new Error("Invalid or duplicate feed in backup; migration stopped.");
    ids.add(feed.id);
  }
  const [existing] = await d1Query([{ sql: "SELECT key FROM app_kv LIMIT 1" }]);
  if (existing.results?.length) throw new Error("D1 already contains data; refusing to overwrite it.");
  const entries = Object.entries(backup.records);
  if (entries.some(([key]) => key !== "feeds" && key !== "email-to-notion-config" && key !== "calendar-sync:scheduler" && ![...ids].some(id => key === `calendar-sync:feed-${id}` || key === `calendar-sync:meta-${id}`))) throw new Error("Unexpected backup key.");
  await d1Query([
    ...entries.map(([key, value]) => ({ sql: "INSERT INTO app_kv (key, value) VALUES (?, ?)", params: [key, JSON.stringify(value)] })),
    ...d1LogStatements([...backup.logs].reverse().slice(-100))
  ]);
  const restored = await d1ReadMany(entries.map(([key]) => key));
  if (restored.some((value, i) => JSON.stringify(value) !== JSON.stringify(entries[i][1]))) throw new Error("D1 verification failed; backend must not be switched.");
  // Runtime requires this marker before reading or modifying configuration.
  await d1Query([d1Put("migration:ready", true)]);
  return feeds.length;
}
