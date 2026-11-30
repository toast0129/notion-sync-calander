import { randomUUID } from "crypto";
import { AppError, getBaseUrl } from "./env";
import { useD1, d1Query, d1RequireConfig, d1WriteConfig } from "./d1";
import type { CalendarFeed, CalendarFeedInput, EmailToNotionConfig } from "./types";

const KV_KEY = "feeds";
const EMAIL_TO_NOTION_KEY = "email-to-notion-config";
const EMPTY_EMAIL_TO_NOTION_CONFIG: EmailToNotionConfig = {
  enabled: false,
  databaseId: "",
  mappings: []
};

async function kvReadFeeds(): Promise<CalendarFeed[]> {
  const { Redis } = await import("@upstash/redis");
  const redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_KV_REST_API_URL!,
    token: process.env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN!,
  });
  const data = await redis.get<CalendarFeed[]>(KV_KEY);
  return data ?? [];
}

async function kvWriteFeeds(feeds: CalendarFeed[]): Promise<void> {
  const { Redis } = await import("@upstash/redis");
  const redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_KV_REST_API_URL!,
    token: process.env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN!,
  });
  await redis.set(KV_KEY, feeds);
}

async function localReadFeeds(): Promise<CalendarFeed[]> {
  const { mkdir, readFile, writeFile } = await import("fs/promises");
  const path = await import("path");
  const dataDir = path.join(process.cwd(), "data");
  const dataFile = path.join(dataDir, "feeds.json");
  await mkdir(dataDir, { recursive: true });
  try {
    const raw = await readFile(dataFile, "utf8");
    return JSON.parse(raw) as CalendarFeed[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await writeFile(dataFile, "[]", "utf8");
    return [];
  }
}

async function localWriteFeeds(feeds: CalendarFeed[]): Promise<void> {
  const { mkdir, writeFile } = await import("fs/promises");
  const path = await import("path");
  const dataDir = path.join(process.cwd(), "data");
  const dataFile = path.join(dataDir, "feeds.json");
  await mkdir(dataDir, { recursive: true });
  await writeFile(dataFile, JSON.stringify(feeds, null, 2), "utf8");
}

async function localReadEmailToNotionConfig(): Promise<EmailToNotionConfig> {
  const { mkdir, readFile, writeFile } = await import("fs/promises");
  const path = await import("path");
  const dataDir = path.join(process.cwd(), "data");
  const dataFile = path.join(dataDir, "email-to-notion.json");
  await mkdir(dataDir, { recursive: true });
  try {
    const raw = await readFile(dataFile, "utf8");
    return { ...EMPTY_EMAIL_TO_NOTION_CONFIG, ...(JSON.parse(raw) as EmailToNotionConfig) };
  } catch {
    await writeFile(dataFile, JSON.stringify(EMPTY_EMAIL_TO_NOTION_CONFIG, null, 2), "utf8");
    return EMPTY_EMAIL_TO_NOTION_CONFIG;
  }
}

async function localWriteEmailToNotionConfig(config: EmailToNotionConfig): Promise<void> {
  const { mkdir, writeFile } = await import("fs/promises");
  const path = await import("path");
  const dataDir = path.join(process.cwd(), "data");
  const dataFile = path.join(dataDir, "email-to-notion.json");
  await mkdir(dataDir, { recursive: true });
  await writeFile(dataFile, JSON.stringify(config, null, 2), "utf8");
}

async function kvReadEmailToNotionConfig(): Promise<EmailToNotionConfig> {
  const { Redis } = await import("@upstash/redis");
  const redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_KV_REST_API_URL!,
    token: process.env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN!,
  });
  const data = await redis.get<EmailToNotionConfig>(EMAIL_TO_NOTION_KEY);
  return { ...EMPTY_EMAIL_TO_NOTION_CONFIG, ...(data ?? {}) };
}

async function kvWriteEmailToNotionConfig(config: EmailToNotionConfig): Promise<void> {
  const { Redis } = await import("@upstash/redis");
  const redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_KV_REST_API_URL!,
    token: process.env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN!,
  });
  await redis.set(EMAIL_TO_NOTION_KEY, config);
}

function useKv(): boolean {
  return Boolean(process.env.UPSTASH_REDIS_REST_KV_REST_API_URL && process.env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN);
}

export async function readFeeds(): Promise<CalendarFeed[]> {
  if (useD1()) return d1RequireConfig<CalendarFeed[]>(KV_KEY);
  return useKv() ? kvReadFeeds() : localReadFeeds();
}

export async function writeFeeds(feeds: CalendarFeed[]): Promise<void> {
  if (process.env.STORAGE_READ_ONLY === "true") throw new AppError("資料搬移中，暫停修改設定，請稍後再試。", 503);
  if (useD1()) return d1WriteConfig(KV_KEY, feeds);
  return useKv() ? kvWriteFeeds(feeds) : localWriteFeeds(feeds);
}

// Restore uses a conditional write so a concurrent settings change is not lost.
export async function writeFeedsIfUnchanged(expected: CalendarFeed[], feeds: CalendarFeed[]): Promise<boolean> {
  if (process.env.STORAGE_READ_ONLY === "true") throw new AppError("資料搬移中，暫停修改設定，請稍後再試。", 503);
  if (useD1()) {
    await d1RequireConfig(KV_KEY);
    const [result] = await d1Query([{
      sql: "UPDATE app_kv SET value = ? WHERE key = ? AND value = ? RETURNING key",
      params: [JSON.stringify(feeds), KV_KEY, JSON.stringify(expected)]
    }]);
    return result.results?.length === 1;
  }
  if (useKv()) {
    const { Redis } = await import("@upstash/redis");
    const redis = new Redis({ url: process.env.UPSTASH_REDIS_REST_KV_REST_API_URL!, token: process.env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN! });
    return Number(await redis.eval("local old = redis.call('get', KEYS[1]); if (old or '[]') ~= ARGV[1] then return 0 end; redis.call('set', KEYS[1], ARGV[2]); return 1", [KV_KEY], [JSON.stringify(expected), JSON.stringify(feeds)])) === 1;
  }
  if (process.env.VERCEL) throw new AppError("Persistent storage is not configured.", 503);
  if (JSON.stringify(await localReadFeeds()) !== JSON.stringify(expected)) return false;
  await localWriteFeeds(feeds);
  return true;
}

export async function createFeed(input: CalendarFeedInput) {
  const now = new Date().toISOString();
  const id = randomUUID();
  const feed: CalendarFeed = {
    ...input,
    id,
    state: input.disabled ? "disabled" : "available",
    calendarUrl: `${getBaseUrl()}/api/calendar-feed/${id}.ics`,
    createdAt: now,
    updatedAt: now
  };
  const feeds = await readFeeds();
  feeds.unshift(feed);
  await writeFeeds(feeds);
  return feed;
}

export async function updateFeed(id: string, input: CalendarFeedInput) {
  const feeds = await readFeeds();
  const index = feeds.findIndex((feed) => feed.id === id);
  if (index === -1) return null;
  const existing = feeds[index];
  const updated: CalendarFeed = {
    ...existing,
    ...input,
    id,
    state: input.disabled ? "disabled" : "available",
    calendarUrl: `${getBaseUrl()}/api/calendar-feed/${id}.ics`,
    errorMessage: undefined,
    updatedAt: new Date().toISOString()
  };
  feeds[index] = updated;
  await writeFeeds(feeds);
  return updated;
}

export async function updateFeedStatus(
  id: string,
  patch: Pick<CalendarFeed, "state"> &
    Partial<Pick<CalendarFeed, "errorMessage" | "lastUpdated">>
) {
  const feeds = await readFeeds();
  const index = feeds.findIndex((feed) => feed.id === id);
  if (index === -1) return null;
  feeds[index] = {
    ...feeds[index],
    ...patch,
    errorMessage: patch.state === "error" ? patch.errorMessage : undefined,
    updatedAt: new Date().toISOString()
  };
  await writeFeeds(feeds);
  return feeds[index];
}

export async function deleteFeed(id: string) {
  const feeds = await readFeeds();
  const nextFeeds = feeds.filter((feed) => feed.id !== id);
  if (feeds.length === nextFeeds.length) return false;
  await writeFeeds(nextFeeds);
  return true;
}

export async function getFeed(id: string) {
  const feeds = await readFeeds();
  return feeds.find((feed) => feed.id === id) ?? null;
}

export async function readEmailToNotionConfig(): Promise<EmailToNotionConfig> {
  if (useD1()) return d1RequireConfig<EmailToNotionConfig>(EMAIL_TO_NOTION_KEY);
  return useKv() ? kvReadEmailToNotionConfig() : localReadEmailToNotionConfig();
}

export async function writeEmailToNotionConfig(input: EmailToNotionConfig): Promise<EmailToNotionConfig> {
  if (process.env.STORAGE_READ_ONLY === "true") throw new AppError("資料搬移中，暫停修改設定，請稍後再試。", 503);
  const config: EmailToNotionConfig = {
    ...input,
    databaseId: input.databaseId.trim(),
    mappings: input.mappings.filter((mapping) => mapping.field && mapping.property.trim()),
    defaultStatus: input.defaultStatus?.trim() || undefined,
    defaultCategory: input.defaultCategory?.trim() || undefined,
    updatedAt: new Date().toISOString()
  };
  await (useD1() ? d1WriteConfig(EMAIL_TO_NOTION_KEY, config) : useKv() ? kvWriteEmailToNotionConfig(config) : localWriteEmailToNotionConfig(config));
  return config;
}
