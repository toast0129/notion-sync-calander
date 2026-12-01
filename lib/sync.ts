import { createHash, randomUUID } from "crypto";
import { AppError } from "./env";
import { buildCalendar } from "./ics";
import { getDatabaseProperties, getFeedEvents, queryDatabasePages, validateFeedSettings } from "./notion";
import { readFeeds } from "./store";
import { acquireSyncLock, readSnapshot, readSnapshotMeta, readSnapshotMetas, writeSyncBatch, readSchedulerStatus, writeSchedulerStatus } from "./sync-store";
import type { CalendarFeed, FeedSnapshot, NotionPageEvent, SyncLog } from "./types";

// Hash source content, not generated ICS: DTSTAMP changes on every render.
export function eventContentHash(version: string, events: NotionPageEvent[]) {
  const normalized = events.map(event => [event.id, event.title, event.start, event.end ?? null,
    event.allDay, event.location ?? null, event.description, event.url, event.lastEditedTime])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return createHash("sha256").update(JSON.stringify([version, normalized])).digest("hex");
}

export function feedVersion(feed: CalendarFeed) {
  return createHash("sha256").update(JSON.stringify([
    feed.name, feed.databaseId, feed.dateProperty, feed.titleProperty, feed.locationProperty,
    feed.descriptionProperties, feed.filters, feed.filterMode ?? "and", feed.refreshRate, Boolean(feed.disabled)
  ])).digest("hex");
}

export async function matchingSnapshot(feed: CalendarFeed) {
  const snapshot = await readSnapshot(feed.id);
  return snapshot?.version === feedVersion(feed) ? snapshot : null;
}

export function nextSyncTime(time: number, rate: number) {
  const interval = rate * 1000;
  return new Date((Math.floor(time / interval) + 1) * interval).toISOString();
}

export async function feedWithSyncState(feed: CalendarFeed, knownMeta?: Omit<FeedSnapshot, "calendar"> | null): Promise<CalendarFeed> {
  const meta = knownMeta === undefined ? await readSnapshotMeta(feed.id) : knownMeta;
  const snapshot = meta?.version === feedVersion(feed) ? meta : null;
  return {
    ...feed,
    state: feed.disabled ? "disabled" : snapshot?.errorMessage ? "error" : "available",
    errorMessage: snapshot?.errorMessage,
    lastUpdated: snapshot?.lastSuccessAt,
    lastAttemptAt: snapshot?.lastAttemptAt,
    nextSyncAt: snapshot?.nextSyncAt,
    eventCount: snapshot?.eventCount,
    syncDelayed: !feed.disabled && (!snapshot?.lastSuccessAt || Date.now() > Date.parse(snapshot.lastSuccessAt) + feed.refreshRate * 1000 + 60000)
  };
}

export async function syncFeeds(source: SyncLog["source"], onlyFeedId?: string) {
  const release = await acquireSyncLock();
  if (!release) throw new AppError("A sync is already running. Please try again shortly.", 409);
  const started = Date.now();
  const deadline = started + 150000;
  const results: Array<{ feedId: string; ok: boolean; error?: string }> = [];
  try {
    const previousHealth = source === "scheduled" ? await readSchedulerStatus() : null;
    if (source === "scheduled") await writeSchedulerStatus({ ...previousHealth, lastStartedAt: new Date(started).toISOString(), errorMessage: undefined });
    const allFeeds = await readFeeds();
    const metas = await readSnapshotMetas(allFeeds.map(feed => feed.id));
    const metaById = new Map(allFeeds.map((feed, index) => [feed.id, metas[index]]));
    if (onlyFeedId && !allFeeds.some(feed => feed.id === onlyFeedId)) throw new AppError("Feed not found.", 404);
    if (onlyFeedId && allFeeds.find(feed => feed.id === onlyFeedId)?.disabled) throw new AppError("Feed is disabled.", 400);
    const groups = new Map<string, CalendarFeed[]>();
    for (const [index, feed] of allFeeds.entries()) {
      if (feed.disabled || (onlyFeedId && feed.id !== onlyFeedId)) continue;
      const meta = metas[index];
      const snapshot = meta?.version === feedVersion(feed) ? meta : null;
      if (source === "manual" && snapshot?.contentHash && !snapshot.errorMessage && started - Date.parse(snapshot.lastAttemptAt) < 30000) {
        results.push({ feedId: feed.id, ok: true });
        continue;
      }
      if (!onlyFeedId && snapshot && !snapshot.errorMessage && Date.parse(snapshot.nextSyncAt) > started) continue;
      groups.set(feed.databaseId, [...(groups.get(feed.databaseId) ?? []), feed]);
    }
    for (const [databaseId, feeds] of groups) {
      let pages: Awaited<ReturnType<typeof queryDatabasePages>> | undefined;
      let properties: Awaited<ReturnType<typeof getDatabaseProperties>> | undefined;
      let databaseError: unknown;
      try {
        if (Date.now() > deadline) throw new AppError("Sync time limit reached; remaining calendars will retry next run.", 504);
        properties = await getDatabaseProperties(databaseId);
        pages = await queryDatabasePages(databaseId, deadline);
      } catch (error) { databaseError = error; }
      const currentFeeds = new Map((await readFeeds()).map(feed => [feed.id, feed]));
      const pending: Array<{ id: string; snapshot: FeedSnapshot; updateCalendar: boolean }> = [];
      const logs: SyncLog[] = [];
      for (const feed of feeds) {
        if (Date.now() > started + 220000) throw new AppError("Sync time limit reached; unfinished calendars will retry next run.", 504);
        const version = feedVersion(feed);
        const knownMeta = metaById.get(feed.id);
        const old = knownMeta?.version === version ? knownMeta : null;
        let snapshot: FeedSnapshot;
        let updateCalendar = false;
        const attemptTime = new Date().toISOString();
        try {
          if (databaseError) throw databaseError;
          await validateFeedSettings(feed, properties);
          const events = await getFeedEvents(feed, pages);
          const contentHash = eventContentHash(version, events);
          updateCalendar = !old?.contentHash || old.contentHash !== contentHash || source === "subscription";
          snapshot = {
            version, contentHash, calendar: updateCalendar ? buildCalendar(feed, events) : undefined, eventCount: events.length,
            contentChangedAt: updateCalendar ? attemptTime : old?.contentChangedAt,
            lastLoggedAt: old?.lastLoggedAt,
            lastSuccessAt: new Date().toISOString(), lastAttemptAt: attemptTime,
            nextSyncAt: nextSyncTime(Date.now(), feed.refreshRate)
          };
        } catch (error) {
          updateCalendar = !old;
          snapshot = {
            ...old, version, lastAttemptAt: attemptTime,
            nextSyncAt: nextSyncTime(Date.now(), 300),
            errorMessage: error instanceof Error ? error.message : "Sync failed."
          };
        }
        const current = currentFeeds.get(feed.id);
        if (!current || current.disabled || feedVersion(current) !== version) continue;
        // Changed content, failures, recovery and manual checks remain immediate.
        // Unchanged scheduled successes get at most one summary per feed/hour.
        const shouldLog = source !== "scheduled" || updateCalendar || Boolean(snapshot.errorMessage) || Boolean(old?.errorMessage)
          || !old?.lastLoggedAt || Date.parse(attemptTime) - Date.parse(old.lastLoggedAt) >= 3600000;
        if (shouldLog) snapshot.lastLoggedAt = attemptTime;
        pending.push({ id: feed.id, snapshot, updateCalendar });
        if (shouldLog) logs.push({
          id: randomUUID(), feedName: feed.name, time: attemptTime, source,
          status: snapshot.errorMessage ? "error" : "success",
          eventCount: snapshot.errorMessage ? undefined : snapshot.eventCount, message: snapshot.errorMessage
        });
        results.push({ feedId: feed.id, ok: !snapshot.errorMessage, error: snapshot.errorMessage });
      }
      await writeSyncBatch(pending, logs);
    }
    if (source === "scheduled") await writeSchedulerStatus({
      lastStartedAt: new Date(started).toISOString(), lastFinishedAt: new Date().toISOString(),
      errorMessage: results.some(result => !result.ok) ? "Some calendars failed; last successful data was retained." : undefined
    });
    return results;
  } finally { await release(); }
}
