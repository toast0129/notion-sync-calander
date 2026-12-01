import { toErrorResponse } from "@/lib/env";
import { readSyncLogs } from "@/lib/sync-store";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json({ logs: await readSyncLogs() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return toErrorResponse(error); }
}
