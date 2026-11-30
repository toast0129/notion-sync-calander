import { AppError, isStorageQuotaError } from "@/lib/env";
import { getFeed } from "@/lib/store";
import { matchingSnapshot, syncFeeds } from "@/lib/sync";
export const dynamic = "force-dynamic";
export const maxDuration = 240;
export async function GET(_request: Request, context: { params: Promise<{ feedId: string }> }) {
  try {
    const { feedId: rawId } = await context.params;
    const feedId = rawId.endsWith(".ics") ? rawId.slice(0, -4) : rawId;
    const feed = await getFeed(feedId);
    if (!feed) return new Response("Feed not found.", { status: 404 });
    if (feed.disabled) return new Response("Feed disabled.", { status: 410 });
    let snapshot = await matchingSnapshot(feed);
    if (!snapshot?.calendar) {
      await syncFeeds("subscription", feedId);
      const current = await getFeed(feedId);
      if (!current) return new Response("Feed not found.", { status: 404 });
      if (current.disabled) return new Response("Feed disabled.", { status: 410 });
      snapshot = await matchingSnapshot(current);
    }
    if (!snapshot?.calendar) throw new AppError(snapshot?.errorMessage ?? "Calendar is being prepared. Please retry shortly.", 503);
    return new Response(snapshot.calendar, { headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="' + feedId + '.ics"',
      "Cache-Control": "no-cache, max-age=0, must-revalidate",
      "X-Calendar-Last-Success": snapshot.lastSuccessAt ?? "",
      "X-Calendar-Stale": String(Boolean(snapshot.errorMessage) || Date.now() > Date.parse(snapshot.nextSyncAt) + 60000)
    } });
  } catch (error) {
    const quota = isStorageQuotaError(error);
    return new Response(quota ? "Calendar storage quota reached. Please try again after storage service is restored." : error instanceof Error ? error.message : "Calendar feed error.", {
      status: quota ? 503 : error instanceof AppError ? error.status : 500,
      headers: { "Cache-Control": "no-store", "Retry-After": quota ? "3600" : "30" }
    });
  }
}
