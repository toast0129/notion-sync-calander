import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import { randomUUID } from "crypto";
import { getBaseUrl } from "./env";
import type { CalendarFeed, CalendarFeedInput } from "./types";

const dataDir = path.join(process.cwd(), "data");
const dataFile = path.join(dataDir, "feeds.json");

async function ensureStore() {
  await mkdir(dataDir, { recursive: true });

  try {
    await readFile(dataFile, "utf8");
  } catch {
    await writeFile(dataFile, "[]", "utf8");
  }
}

export async function readFeeds(): Promise<CalendarFeed[]> {
  await ensureStore();
  const raw = await readFile(dataFile, "utf8");
  return JSON.parse(raw) as CalendarFeed[];
}

export async function writeFeeds(feeds: CalendarFeed[]) {
  await ensureStore();
  await writeFile(dataFile, JSON.stringify(feeds, null, 2), "utf8");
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

  if (index === -1) {
    return null;
  }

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

  if (index === -1) {
    return null;
  }

  feeds[index] = {
    ...feeds[index],
    ...patch,
    updatedAt: new Date().toISOString()
  };
  await writeFeeds(feeds);
  return feeds[index];
}

export async function deleteFeed(id: string) {
  const feeds = await readFeeds();
  const nextFeeds = feeds.filter((feed) => feed.id !== id);

  if (feeds.length === nextFeeds.length) {
    return false;
  }

  await writeFeeds(nextFeeds);
  return true;
}

export async function getFeed(id: string) {
  const feeds = await readFeeds();
  return feeds.find((feed) => feed.id === id) ?? null;
}
