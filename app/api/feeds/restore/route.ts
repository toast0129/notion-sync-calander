import { AppError, getBaseUrl, toErrorResponse } from "@/lib/env";
import { MAX_BACKUP_BYTES, parseSettingsBackup, planSettingsRestore } from "@/lib/settings-backup";
import { getDatabaseProperties, validateFeedSettings } from "@/lib/notion";
import { readFeeds, writeFeedsIfUnchanged } from "@/lib/store";

export const dynamic = "force-dynamic";
export const maxDuration = 240;

export async function POST(request: Request) {
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_BACKUP_BYTES) throw new AppError("備份檔案不得超過 1 MB。", 413);
    let backup;
    try { backup = parseSettingsBackup(raw); } catch { throw new AppError("備份格式不正確，尚未修改設定。", 400); }
    if (backup.sourceOrigin !== new URL(getBaseUrl()).origin) throw new AppError("此備份來自不同網站，無法在這裡保留原訂閱網址。", 400);
    const validated = new Set<string>();
    const schemas = new Map<string, Awaited<ReturnType<typeof getDatabaseProperties>>>();
    for (let attempt = 0; attempt < 3; attempt++) {
      // Never restore on top of an unreadable database or assume it is empty.
      const current = await readFeeds();
      const plan = planSettingsRestore(current, backup);
      for (const feed of plan.added) {
        if (validated.has(feed.id)) continue;
        if (!schemas.has(feed.databaseId)) schemas.set(feed.databaseId, await getDatabaseProperties(feed.databaseId));
        await validateFeedSettings(feed, schemas.get(feed.databaseId));
        validated.add(feed.id);
      }
      if (!plan.added.length || await writeFeedsIfUnchanged(current, plan.feeds)) {
        return Response.json({ restored: plan.added.length, skipped: plan.skipped, conflicts: plan.conflicts }, { headers: { "Cache-Control": "no-store" } });
      }
    }
    throw new AppError("設定正在被修改，請重新載入後再還原。", 409);
  } catch (error) { return toErrorResponse(error); }
}
