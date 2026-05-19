import { AppError } from "@/lib/env";
import { buildCalendar } from "@/lib/ics";
import { getFeedEvents, validateFeedSettings } from "@/lib/notion";
import { getFeed, updateFeedStatus } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ feedId: string }> }
) {
  const params = await context.params;
  const feedId = params.feedId.endsWith(".ics")
    ? params.feedId.slice(0, -4)
    : params.feedId;
  const feed = await getFeed(feedId);

  if (!feed) {
    return new Response("Feed not found.", { status: 404 });
  }

  if (feed.disabled) {
    return new Response("Feed disabled.", { status: 410 });
  }

  try {
    await validateFeedSettings(feed);
    const events = await getFeedEvents(feed);
    const calendar = buildCalendar(feed, events);
    await updateFeedStatus(feed.id, {
      state: "available",
      errorMessage: undefined,
      lastUpdated: new Date().toISOString()
    });

    return new Response(calendar, {
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": `inline; filename="${feed.id}.ics"`,
        "Cache-Control": "public, max-age=60, stale-while-revalidate=300"
      }
    });
  } catch (error) {
    await updateFeedStatus(feed.id, {
      state: "error",
      errorMessage: error instanceof Error ? error.message : "Failed to build calendar."
    });

    const status = error instanceof AppError ? error.status : 500;
    return new Response(error instanceof Error ? error.message : "Calendar feed error.", {
      status
    });
  }
}
