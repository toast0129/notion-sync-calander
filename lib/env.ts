export function getBaseUrl() {
  return (
    process.env.NEXT_PUBLIC_BASE_URL?.replace(/\/$/, "") ||
    "http://localhost:3000"
  );
}

export function getNotionToken() {
  return process.env.NOTION_TOKEN?.trim();
}

export function requireNotionToken() {
  const token = getNotionToken();

  if (!token) {
    throw new AppError(
      "NOTION_TOKEN is not configured. Add it to .env.local and restart the server.",
      503
    );
  }

  return token;
}

export class AppError extends Error {
  status: number;
  retryAfterMs?: number;

  constructor(message: string, status = 500) {
    super(message);
    this.name = "AppError";
    this.status = status;
  }
}

export function toErrorResponse(error: unknown) {
  if (isStorageQuotaError(error)) {
    return Response.json({
      error: "資料庫已達方案用量上限，暫時無法讀取或同步。這不代表行事曆已被刪除；請檢查目前儲存服務的用量並等待額度恢復。",
      code: "STORAGE_QUOTA_EXCEEDED"
    }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const status = error instanceof AppError ? error.status : 500;
  const message =
    error instanceof Error ? error.message : "Unexpected server error.";

  return Response.json({ error: message }, { status });
}

export function isStorageQuotaError(error: unknown) {
  return error instanceof Error && /reached current Fixed plan limits|max requests limit exceeded|monthly (?:bandwidth|command).*limit|D1 quota exceeded/i.test(error.message);
}
