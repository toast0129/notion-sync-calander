import { createHash } from "crypto";
import type { CalendarFeed } from "./types";

export function feedVersion(feed: CalendarFeed) {
  return createHash("sha256").update(JSON.stringify([
    feed.name, feed.databaseId, feed.dateProperty, feed.titleProperty, feed.locationProperty,
    feed.descriptionProperties, feed.filters, feed.filterMode ?? "and", feed.refreshRate, Boolean(feed.disabled)
  ])).digest("hex");
}
