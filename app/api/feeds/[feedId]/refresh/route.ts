import { AppError, toErrorResponse } from "@/lib/env";
import { syncFeeds, feedWithSyncState } from "@/lib/sync";
import { getFeed } from "@/lib/store";
export const dynamic = "force-dynamic";
export const maxDuration = 240;
export async function POST(_request: Request, context: { params: Promise<{ feedId: string }> }) {
  try {
    const { feedId } = await context.params;
    const results = await syncFeeds("manual", feedId);
    const result = results.find(result => result.feedId === feedId);
    if (!result?.ok) throw new AppError(result?.error ?? "Calendar settings changed during sync. Please retry.", 503);
    const rawFeed = await getFeed(feedId);
    if (!rawFeed) throw new AppError("Feed not found.", 404);
    const feed = await feedWithSyncState(rawFeed);
    return Response.json({ ok: true, lastUpdated: feed.lastUpdated, eventCount: feed.eventCount, feed });
  } catch (error) { return toErrorResponse(error); }
}
