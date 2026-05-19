import { toErrorResponse } from "@/lib/env";
import { getDatabaseProperties } from "@/lib/notion";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ databaseId: string }> }
) {
  try {
    const { databaseId } = await context.params;
    return Response.json({
      properties: await getDatabaseProperties(decodeURIComponent(databaseId))
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
