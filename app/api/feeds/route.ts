import { AppError, toErrorResponse } from "@/lib/env";
import { validateFeedSettings } from "@/lib/notion";
import { createFeed, readFeeds } from "@/lib/store";
import type { CalendarFeedInput } from "@/lib/types";
import { feedWithSyncState } from "@/lib/sync";
import { readSchedulerStatus, readSyncLogs, readSnapshotMetas } from "@/lib/sync-store";
import { createHash } from "crypto";

export const dynamic = "force-dynamic";

const REFRESH_RATES = new Set([300, 900, 1800, 3600]);

function parseFeedInput(body: Partial<CalendarFeedInput>): CalendarFeedInput {
  if (!body.name?.trim()) {
    throw new AppError("Calendar name is required.", 400);
  }

  if (!body.databaseId?.trim()) {
    throw new AppError("Notion database is required.", 400);
  }

  if (!body.dateProperty?.trim()) {
    throw new AppError("Date property is required.", 400);
  }

  if (!body.titleProperty?.trim()) {
    throw new AppError("Title property is required.", 400);
  }

  if (!REFRESH_RATES.has(Number(body.refreshRate))) {
    throw new AppError("Unsupported refresh rate.", 400);
  }

  return {
    name: body.name.trim(),
    databaseId: body.databaseId.trim(),
    refreshRate: Number(body.refreshRate),
    dateProperty: body.dateProperty.trim(),
    titleProperty: body.titleProperty.trim(),
    locationProperty: body.locationProperty?.trim() || undefined,
    descriptionProperties: Array.isArray(body.descriptionProperties)
      ? body.descriptionProperties.filter(Boolean)
      : [],
    filters: Array.isArray(body.filters) ? body.filters : [],
    filterMode: body.filterMode === "or" ? "or" : "and",
    disabled: Boolean(body.disabled)
  };
}

export async function GET(request?: Request) {
  try {
    const url = request ? new URL(request.url) : null;
    if (url?.searchParams.get("view") === "status") {
      const [settings, scheduler] = await Promise.all([readFeeds(), readSchedulerStatus()]);
      const revision = createHash("sha256").update(JSON.stringify(settings)).digest("hex");
      const metas = await readSnapshotMetas(settings.map(feed => feed.id));
      const statuses = await Promise.all(settings.map(async (feed, index) => {
        const { id, state, errorMessage, lastUpdated, lastAttemptAt, nextSyncAt, eventCount, syncDelayed } = await feedWithSyncState(feed, metas[index]);
        return { id, state, errorMessage, lastUpdated, lastAttemptAt, nextSyncAt, eventCount, syncDelayed };
      }));
      return Response.json({ revision, settings: url.searchParams.get("revision") === revision ? undefined : settings, statuses, scheduler }, { headers: { "Cache-Control": "no-store" } });
    }
    const [feeds, logs, scheduler] = await Promise.all([
      readFeeds().then(async feeds => {
        const metas = await readSnapshotMetas(feeds.map(feed => feed.id));
        return Promise.all(feeds.map((feed, index) => feedWithSyncState(feed, metas[index])));
      }),
      readSyncLogs(), readSchedulerStatus()
    ]);
    return Response.json({ feeds, logs, scheduler }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const input = parseFeedInput((await request.json()) as Partial<CalendarFeedInput>);
    await validateFeedSettings(input);
    return Response.json({ feed: await createFeed(input) }, { status: 201 });
  } catch (error) {
    return toErrorResponse(error);
  }
}
