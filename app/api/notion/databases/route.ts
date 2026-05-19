import { listDatabases } from "@/lib/notion";
import { toErrorResponse } from "@/lib/env";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json({ databases: await listDatabases() });
  } catch (error) {
    return toErrorResponse(error);
  }
}
