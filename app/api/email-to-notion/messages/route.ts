import { AppError, toErrorResponse } from "@/lib/env";
import { createNotionPageFromEmail, validateEmailToNotionConfig } from "@/lib/notion";
import { readEmailToNotionConfig } from "@/lib/store";
import type { EmailToNotionMessage } from "@/lib/types";

export const dynamic = "force-dynamic";

function assertWebhookSecret(request: Request) {
  const secret = process.env.EMAIL_TO_NOTION_WEBHOOK_SECRET?.trim();
  if (!secret) {
    return;
  }

  const url = new URL(request.url);
  const supplied = request.headers.get("x-email-to-notion-secret") || url.searchParams.get("secret");

  if (supplied !== secret) {
    throw new AppError("Invalid email webhook secret.", 401);
  }
}

function emailAddresses(value: string | undefined) {
  if (!value) {
    return undefined;
  }

  const matches = value.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi);
  return matches?.join("\n") || value.trim();
}

function parseMessage(body: Partial<EmailToNotionMessage>): EmailToNotionMessage {
  return {
    subject: body.subject?.trim() ?? "",
    from: body.from?.trim() || undefined,
    to: emailAddresses(body.to),
    cc: emailAddresses(body.cc),
    receivedAt: body.receivedAt?.trim() || new Date().toISOString(),
    body: body.body?.trim() || undefined,
    gmailUrl: body.gmailUrl?.trim() || undefined,
    attachments: Array.isArray(body.attachments)
      ? body.attachments.map((attachment) => String(attachment).trim()).filter(Boolean)
      : [],
    status: body.status?.trim() || undefined,
    category: body.category?.trim() || undefined
  };
}

export async function POST(request: Request) {
  try {
    assertWebhookSecret(request);

    const config = await readEmailToNotionConfig();
    if (!config.enabled) {
      throw new AppError("Email to Notion is disabled.", 400);
    }

    await validateEmailToNotionConfig(config);
    const message = parseMessage((await request.json()) as Partial<EmailToNotionMessage>);
    const page = await createNotionPageFromEmail(config, message);

    return Response.json({
      ok: true,
      page
    }, { status: 201 });
  } catch (error) {
    return toErrorResponse(error);
  }
}
