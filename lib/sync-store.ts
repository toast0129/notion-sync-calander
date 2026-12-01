import { randomUUID } from "crypto";
import { gzipSync, gunzipSync } from "zlib";
import { mkdir, readFile, writeFile, rename } from "fs/promises";
import path from "path";
import { Redis } from "@upstash/redis";
import { useD1, d1Query, d1Put, d1Read, d1ReadMany, d1RequireConfig, d1LogStatements, d1AcquireLock, d1ReleaseLock } from "./d1";
import type { FeedSnapshot, SchedulerStatus, SyncLog } from "./types";

const localLocks = new Map<string, { token: string; expires: number }>();
export function syncRedis() {
  const url = process.env.UPSTASH_REDIS_REST_KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN;
  if (url && token) return new Redis({ url, token });
  if (process.env.VERCEL) throw new Error("Redis is required for persistent background sync.");
  return null;
}

async function read<T>(key: string): Promise<T | null> {
  if (useD1()) return d1Read<T>(`calendar-sync:${key}`);
  const redis = syncRedis();
  if (redis) return redis.get<T>(`calendar-sync:${key}`);
  try {
    return JSON.parse(await readFile(path.join(process.cwd(), "data", `sync-${key}.json`), "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function write(key: string, value: unknown) {
  if (useD1()) { await d1Query([d1Put(`calendar-sync:${key}`, value)]); return; }
  const redis = syncRedis();
  if (redis) { await redis.set(`calendar-sync:${key}`, value); return; }
  const dir = path.join(process.cwd(), "data");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `sync-${key}.json`);
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value), "utf8");
  await rename(temporary, file);
}

type StoredSnapshot = Omit<FeedSnapshot, "calendar"> & { calendar?: string; calendarGzip?: string };
function packSnapshot(value: FeedSnapshot): StoredSnapshot {
  const { calendar, ...meta } = value;
  return calendar === undefined ? meta : { ...meta, calendarGzip: gzipSync(Buffer.from(calendar, "utf8")).toString("base64") };
}
export async function readSnapshot(id: string): Promise<FeedSnapshot | null> {
  const [stored, meta] = await Promise.all([read<StoredSnapshot>(`feed-${id}`), readSnapshotMeta(id)]);
  if (!stored) return null;
  const { calendarGzip, ...snapshot } = stored;
  // Existing uncompressed records remain readable during rollout.
  const latest = meta?.version === snapshot.version ? { ...snapshot, ...meta, errorMessage: meta.errorMessage } : snapshot;
  return calendarGzip ? { ...latest, calendar: gunzipSync(Buffer.from(calendarGzip, "base64")).toString("utf8") } : latest;
}
export const readSnapshotMeta = (id: string) => read<Omit<FeedSnapshot, "calendar">>(`meta-${id}`);
export async function readSnapshotMetas(ids: string[]) {
  if (!ids.length) return [];
  if (useD1()) return d1ReadMany<Omit<FeedSnapshot, "calendar">>(ids.map(id => `calendar-sync:meta-${id}`));
  const redis = syncRedis();
  return redis
    ? redis.mget<Array<Omit<FeedSnapshot, "calendar"> | null>>(...ids.map(id => `calendar-sync:meta-${id}`))
    : Promise.all(ids.map(readSnapshotMeta));
}
export async function writeSnapshot(id: string, value: FeedSnapshot) {
  await writeSyncBatch([{ id, snapshot: value }], []);
}

export async function writeSyncBatch(entries: Array<{ id: string; snapshot: FeedSnapshot; updateCalendar?: boolean }>, logs: SyncLog[]) {
  if (!entries.length && !logs.length) return;
  if (useD1()) {
    const statements = entries.flatMap(({ id, snapshot, updateCalendar = true }) => {
      const { calendar: _calendar, ...meta } = snapshot;
      return [...(updateCalendar ? [d1Put(`calendar-sync:feed-${id}`, packSnapshot(snapshot))] : []), d1Put(`calendar-sync:meta-${id}`, meta)];
    });
    await d1Query([...statements, ...d1LogStatements(logs)]);
    return;
  }
  const redis = syncRedis();
  if (redis) {
    const values: Record<string, unknown> = {};
    for (const { id, snapshot, updateCalendar = true } of entries) {
      const { calendar: _calendar, ...meta } = snapshot;
      if (updateCalendar) values[`calendar-sync:feed-${id}`] = packSnapshot(snapshot);
      values[`calendar-sync:meta-${id}`] = meta;
    }
    if (!logs.length) { if (entries.length) await redis.mset(values); return; }
    const transaction = redis.multi();
    if (entries.length) transaction.mset(values);
    transaction.lpush("calendar-sync:logs", ...logs);
    transaction.ltrim("calendar-sync:logs", 0, 99);
    await transaction.exec();
  } else {
    for (const { id, snapshot, updateCalendar = true } of entries) {
      const { calendar: _calendar, ...meta } = snapshot;
      if (updateCalendar) await write(`feed-${id}`, packSnapshot(snapshot));
      await write(`meta-${id}`, meta);
    }
    if (logs.length) await write("logs", [...logs].reverse().concat((await read<SyncLog[]>("logs")) ?? []).slice(0, 100));
  }
}
export const readSchedulerStatus = () => read<SchedulerStatus>("scheduler");
export const writeSchedulerStatus = (value: SchedulerStatus) => write("scheduler", value);

export async function appendSyncLog(log: SyncLog) {
  if (useD1()) { await d1Query(d1LogStatements([log])); return; }
  const redis = syncRedis();
  if (redis) {
    const transaction = redis.multi();
    transaction.lpush("calendar-sync:logs", log);
    transaction.ltrim("calendar-sync:logs", 0, 99);
    await transaction.exec();
  } else {
    await write("logs", [log, ...((await read<SyncLog[]>("logs")) ?? [])].slice(0, 100));
  }
}

export async function readSyncLogs(): Promise<SyncLog[]> {
  if (useD1()) {
    const [result] = await d1Query([{ sql: "SELECT value FROM sync_logs ORDER BY sequence DESC LIMIT 30" }]);
    return (result.results ?? []).map(row => JSON.parse(String(row.value)) as SyncLog);
  }
  const redis = syncRedis();
  return redis ? redis.lrange<SyncLog>("calendar-sync:logs", 0, 29) : (await read<SyncLog[]>("logs"))?.slice(0, 30) ?? [];
}

// Ownership check prevents an expired worker from unlocking a newer worker.
export async function acquireSyncLock(): Promise<null | (() => Promise<void>)> {
  if (useD1()) {
    await d1RequireConfig("feeds");
    const token = randomUUID();
    if (!(await d1AcquireLock(token))) return null;
    return () => d1ReleaseLock(token);
  }
  const redis = syncRedis();
  const key = "calendar-sync:lock";
  const token = randomUUID();
  if (redis) {
    if (!(await redis.set(key, token, { nx: true, ex: 300 }))) return null;
    return async () => {
      await redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", [key], [token]);
    };
  }
  const lock = localLocks.get(key);
  if (lock && lock.expires > Date.now()) return null;
  localLocks.set(key, { token, expires: Date.now() + 300000 });
  return async () => { if (localLocks.get(key)?.token === token) localLocks.delete(key); };
}
