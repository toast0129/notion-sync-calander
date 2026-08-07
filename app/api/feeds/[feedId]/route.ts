import { AppError, toErrorResponse } from "@/lib/env";
import { validateFeedSettings } from "@/lib/notion";
import { deleteFeed, updateFeed } from "@/lib/store";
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

export async function PUT(
  request: Request,
  context: { params: Promise<{ feedId: string }> }
) {
  try {
    const { feedId } = await context.params;
    const input = parseFeedInput((await request.json()) as Partial<CalendarFeedInput>);
    await validateFeedSettings(input);
    const feed = await updateFeed(feedId, input);

    if (!feed) {
      throw new AppError("Feed not found.", 404);
    }

    return Response.json({ feed });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ feedId: string }> }
) {
  try {
    const { feedId } = await context.params;
    const deleted = await deleteFeed(feedId);

    if (!deleted) {
      throw new AppError("Feed not found.", 404);
    }

    return Response.json({ ok: true });
  } catch (error) {
    return toErrorResponse(error);
  }
}
