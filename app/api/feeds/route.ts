import { AppError, toErrorResponse } from "@/lib/env";
import { validateFeedSettings } from "@/lib/notion";
import { createFeed, readFeeds } from "@/lib/store";
import type { CalendarFeedInput } from "@/lib/types";

export const dynamic = "force-dynamic";

const REFRESH_RATES = new Set([60, 300, 900, 1800, 3600]);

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

export async function GET() {
  try {
    return Response.json({ feeds: await readFeeds() });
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
