import { AppError, toErrorResponse } from "@/lib/env";
import { getFeedEvents, validateFeedSettings } from "@/lib/notion";
import { getFeed, updateFeedStatus } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function POST(
  _request: Request,
  context: { params: Promise<{ feedId: string }> }
) {
  const { feedId } = await context.params;
  try {
    const feed = await getFeed(feedId);
    if (!feed) throw new AppError("Feed not found.", 404);
    if (feed.disabled) throw new AppError("Feed is disabled.", 400);

    await validateFeedSettings(feed);
    const events = await getFeedEvents(feed);
    const eventCount = events.length;

    const lastUpdated = new Date().toISOString();
    await updateFeedStatus(feed.id, { state: "available", lastUpdated });

    return Response.json({ ok: true, lastUpdated, eventCount });
  } catch (error) {
    try {
      await updateFeedStatus(feedId, {
        state: "error",
        errorMessage: error instanceof Error ? error.message : "Refresh failed."
      });
    } catch {}
    return toErrorResponse(error);
  }
}
