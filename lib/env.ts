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
  const status = error instanceof AppError ? error.status : 500;
  const message =
    error instanceof Error ? error.message : "Unexpected server error.";

  return Response.json({ error: message }, { status });
}
