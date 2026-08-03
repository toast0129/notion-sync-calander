import { AppError, getBaseUrl, toErrorResponse } from "@/lib/env";
import { validateEmailToNotionConfig } from "@/lib/notion";
import { readEmailToNotionConfig, writeEmailToNotionConfig } from "@/lib/store";
import type { EmailToNotionConfig, EmailToNotionField } from "@/lib/types";

export const dynamic = "force-dynamic";

const EMAIL_FIELDS = new Set<EmailToNotionField>([
  "subject",
  "from",
  "to",
  "cc",
  "receivedAt",
  "body",
  "gmailUrl",
  "attachments",
  "status",
  "category"
]);

function parseConfig(body: Partial<EmailToNotionConfig>): EmailToNotionConfig {
  return {
    enabled: Boolean(body.enabled),
    databaseId: body.databaseId?.trim() ?? "",
    mappings: Array.isArray(body.mappings)
      ? body.mappings
          .filter((mapping) => EMAIL_FIELDS.has(mapping.field) && mapping.property?.trim())
          .map((mapping) => ({
            field: mapping.field,
            property: mapping.property.trim()
          }))
      : [],
    defaultStatus: body.defaultStatus?.trim() || undefined,
    defaultCategory: body.defaultCategory?.trim() || undefined
  };
}

export async function GET() {
  try {
    return Response.json({
      config: await readEmailToNotionConfig(),
      webhookUrl: `${getBaseUrl()}/api/email-to-notion/messages`
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    const input = parseConfig((await request.json()) as Partial<EmailToNotionConfig>);

    if (!input.databaseId) {
      throw new AppError("Target Notion database is required.", 400);
    }

    await validateEmailToNotionConfig(input);

    return Response.json({
      config: await writeEmailToNotionConfig(input),
      webhookUrl: `${getBaseUrl()}/api/email-to-notion/messages`
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
