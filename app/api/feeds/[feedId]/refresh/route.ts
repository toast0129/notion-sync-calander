import { AppError, toErrorResponse } from "@/lib/env";
import { getFeedEvents, validateFeedSettings } from "@/lib/notion";
import { getFeed, updateFeedStatus } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function POST(
  _request: Request,
  context: { params: Promise<{ feedId: string }> }
) {
  try {
    const { feedId } = await context.params;
    const feed = await getFeed(feedId);

    if (!feed) {
      throw new AppError("Feed not found.", 404);
    }

    if (feed.disabled) {
      const updatedFeed = await updateFeedStatus(feed.id, {
        state: "disabled",
        errorMessage: undefined
      });

      return Response.json({
        feed: updatedFeed,
        eventCount: 0,
        message: "Feed is disabled."
      });
    }

    await validateFeedSettings(feed);
    const events = await getFeedEvents(feed);
    const updatedFeed = await updateFeedStatus(feed.id, {
      state: "available",
      errorMessage: undefined,
      lastUpdated: new Date().toISOString()
    });

    return Response.json({
      feed: updatedFeed,
      eventCount: events.length,
      message:
        events.length === 0
          ? "Feed refreshed. No events matched the current settings."
          : `Feed refreshed. ${events.length} event${events.length === 1 ? "" : "s"} matched.`
    });
  } catch (error) {
    const { feedId } = await context.params;
    const feed = await getFeed(feedId);

    if (feed) {
      await updateFeedStatus(feed.id, {
        state: "error",
        errorMessage: error instanceof Error ? error.message : "Refresh failed."
      });
    }

    return toErrorResponse(error);
  }
}
