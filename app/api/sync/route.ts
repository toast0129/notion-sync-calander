import { timingSafeEqual } from "crypto";
import { AppError, toErrorResponse, isStorageQuotaError } from "@/lib/env";
import { syncFeeds } from "@/lib/sync";

export const dynamic = "force-dynamic";
export const maxDuration = 240;

export async function POST(request: Request) {
  try {
    const secret = process.env.CRON_SECRET;
    if (!secret) throw new AppError("Background sync has not been configured.", 503);
    const expected = Buffer.from(`Bearer ${secret}`);
    const actual = Buffer.from(request.headers.get("authorization") ?? "");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new AppError("Unauthorized.", 401);
    const results = await syncFeeds("scheduled");
    const failed = results.some(result => !result.ok);
    // Source failures are already recorded with their next five-minute attempt.
    // Acknowledge this delivery instead of multiplying full Notion scans via QStash retries.
    return Response.json({ ok: !failed, results, ...(failed ? { retrySuppressed: true } : {}) });
  } catch (error) {
    // Acknowledge delivery to avoid retrying a hard monthly quota failure.
    // The next regular scheduled delivery still checks whether service recovered.
    if (isStorageQuotaError(error)) return Response.json({ ok: false, code: "STORAGE_QUOTA_EXCEEDED", retrySuppressed: true });
    return toErrorResponse(error);
  }
}
