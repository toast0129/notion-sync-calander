import { timingSafeEqual } from "crypto";
import { AppError, toErrorResponse } from "@/lib/env";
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
    return Response.json({ ok: results.every(result => result.ok), results }, { status: results.some(result => !result.ok) ? 503 : 200 });
  } catch (error) { return toErrorResponse(error); }
}
