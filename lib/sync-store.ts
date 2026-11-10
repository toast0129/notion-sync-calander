import { randomUUID } from "crypto";
import { mkdir, readFile, writeFile, rename } from "fs/promises";
import path from "path";
import { Redis } from "@upstash/redis";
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
  const redis = syncRedis();
  if (redis) { await redis.set(`calendar-sync:${key}`, value); return; }
  const dir = path.join(process.cwd(), "data");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `sync-${key}.json`);
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value), "utf8");
  await rename(temporary, file);
}

export const readSnapshot = (id: string) => read<FeedSnapshot>(`feed-${id}`);
export const readSnapshotMeta = (id: string) => read<Omit<FeedSnapshot, "calendar">>(`meta-${id}`);
export async function readSnapshotMetas(ids: string[]) {
  if (!ids.length) return [];
  const redis = syncRedis();
  return redis
    ? redis.mget<Array<Omit<FeedSnapshot, "calendar"> | null>>(...ids.map(id => `calendar-sync:meta-${id}`))
    : Promise.all(ids.map(readSnapshotMeta));
}
export async function writeSnapshot(id: string, value: FeedSnapshot) {
  const { calendar: _calendar, ...meta } = value;
  const redis = syncRedis();
  if (redis) {
    const transaction = redis.multi();
    transaction.set(`calendar-sync:feed-${id}`, value);
    transaction.set(`calendar-sync:meta-${id}`, meta);
    await transaction.exec();
  } else {
    await write(`feed-${id}`, value);
    await write(`meta-${id}`, meta);
  }
}
export const readSchedulerStatus = () => read<SchedulerStatus>("scheduler");
export const writeSchedulerStatus = (value: SchedulerStatus) => write("scheduler", value);

export async function appendSyncLog(log: SyncLog) {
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
  const redis = syncRedis();
  return redis ? redis.lrange<SyncLog>("calendar-sync:logs", 0, 29) : (await read<SyncLog[]>("logs"))?.slice(0, 30) ?? [];
}

// Ownership check prevents an expired worker from unlocking a newer worker.
export async function acquireSyncLock(): Promise<null | (() => Promise<void>)> {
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
