import { AppError, requireNotionToken } from "./env";
import type {
  CalendarFeed,
  DatabaseSummary,
  FeedFilter,
  EmailToNotionConfig,
  EmailToNotionMessage,
  NotionPageEvent,
  NotionPropertyType,
  PropertySummary
} from "./types";

const NOTION_VERSION = "2022-06-28";
const ALLOWED_PROPERTY_TYPES = new Set<NotionPropertyType>([
  "title",
  "date",
  "rich_text",
  "select",
  "multi_select",
  "people",
  "relation",
  "status",
  "checkbox",
  "url"
]);

type TextItem = {
  plain_text?: string;
};

type NotionProperty = {
  type: string;
  [key: string]: unknown;
};

type NotionPage = {
  id: string;
  url: string;
  last_edited_time: string;
  properties: Record<string, NotionProperty>;
};

type NotionDatabase = {
  id: string;
  url: string;
  title?: TextItem[];
  last_edited_time?: string;
  properties: Record<string, NotionProperty>;
};

async function notionRequestOnce<T>(path: string, init?: RequestInit): Promise<T> {
  const token = requireNotionToken();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(`https://api.notion.com/v1${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Notion-Version": NOTION_VERSION,
        ...init?.headers
      }
    });

    const data = (await response.json().catch(() => ({}))) as {
      message?: string;
      code?: string;
    };

    if (!response.ok) {
      if (response.status === 401) {
        throw new AppError("Invalid Notion token.", 401);
      }

      if (response.status === 403 || response.status === 404) {
        throw new AppError("No access to database. Share it with your Notion integration.", response.status);
      }

      const error = new AppError(data.message || "Notion API request failed.", response.status);
      const retryAfter = response.headers.get("retry-after");
      if (retryAfter) error.retryAfterMs = /^\d+(\.\d+)?$/.test(retryAfter)
        ? Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter) - Date.now());
      throw error;
    }

    return data as T;
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    if (error instanceof Error && error.name === "AbortError") {
      throw new AppError("Notion API timeout. Try again in a moment.", 504);
    }

    throw new AppError("Unable to reach Notion API.", 502);
  } finally {
    clearTimeout(timeout);
  }
}

async function notionRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const readOnly = !init?.method || init.method === "GET" || path === "/search" || path.endsWith("/query");
  for (let attempt = 0; ; attempt++) {
    try { return await notionRequestOnce<T>(path, init); }
    catch (error) {
      const transient = error instanceof AppError && (error.status === 429 || error.status >= 500);
      if (!readOnly || !transient || attempt >= 2) throw error;
      const delay = Math.max(1000 * 2 ** attempt, error.retryAfterMs ?? 0);
      // Do not hold the sync lease for a long server-requested cooldown.
      if (delay > 10000) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

function plainText(items: unknown) {
  if (!Array.isArray(items)) {
    return "";
  }

  return items
    .map((item) => (typeof item === "object" && item ? (item as TextItem).plain_text : ""))
    .filter(Boolean)
    .join("");
}

function propertyOptions(property: NotionProperty) {
  const config = property[property.type] as { options?: Array<{ name: string }> } | undefined;
  return config?.options?.map((option) => option.name) ?? [];
}

export async function listDatabases(): Promise<DatabaseSummary[]> {
  const results: DatabaseSummary[] = [];
  let startCursor: string | undefined;

  do {
    const data = await notionRequest<{
      results: NotionDatabase[];
      has_more: boolean;
      next_cursor?: string;
    }>("/search", {
      method: "POST",
      body: JSON.stringify({
        filter: { property: "object", value: "database" },
        sort: { direction: "descending", timestamp: "last_edited_time" },
        start_cursor: startCursor,
        page_size: 100
      })
    });

    results.push(
      ...data.results.map((database) => ({
        id: database.id,
        title: plainText(database.title) || "Untitled database",
        url: database.url,
        lastEditedTime: database.last_edited_time
      }))
    );
    startCursor = data.has_more ? data.next_cursor : undefined;
  } while (startCursor);

  return results;
}

export async function getDatabase(databaseId: string) {
  return notionRequest<NotionDatabase>(`/databases/${encodeURIComponent(databaseId)}`);
}

export async function getDatabaseProperties(databaseId: string): Promise<PropertySummary[]> {
  const database = await getDatabase(databaseId);

  return Object.entries(database.properties)
    .filter(([, property]) => ALLOWED_PROPERTY_TYPES.has(property.type as NotionPropertyType))
    .map(([name, property]) => ({
      name,
      type: property.type as NotionPropertyType,
      options: propertyOptions(property)
    }));
}

export async function validateFeedSettings(feed: CalendarFeed | Omit<CalendarFeed, "id" | "state" | "calendarUrl" | "createdAt" | "updatedAt">, knownProperties?: PropertySummary[]) {
  const properties = knownProperties ?? await getDatabaseProperties(feed.databaseId);
  const byName = new Map(properties.map((property) => [property.name, property]));
  const dateProperty = byName.get(feed.dateProperty);
  const titleProperty = byName.get(feed.titleProperty);

  if (!dateProperty || dateProperty.type !== "date") {
    throw new AppError("Date property is missing or is not a date field.", 400);
  }

  if (!titleProperty || titleProperty.type !== "title") {
    throw new AppError("Title property is missing or is not a title field.", 400);
  }

  for (const filter of feed.filters) {
    if (!byName.has(filter.property)) {
      throw new AppError(`Filter property "${filter.property}" does not exist.`, 400);
    }
  }
}

function textContent(value: unknown) {
  return String(value ?? "").trim();
}

function splitText(value: string, size = 1800) {
  const chunks: string[] = [];
  for (let index = 0; index < value.length; index += size) {
    chunks.push(value.slice(index, index + size));
  }
  return chunks;
}

function cleanEmailLine(line: string) {
  return line
    .replace(/\u00a0/g, " ")
    .replace(/<mailto:[^>]+>/gi, "")
    .replace(/https:\/\/www\.google\.com\/maps\/search\/\S+/gi, "[Google Maps]")
    .replace(/<https?:\/\/[^>\s]+>/gi, "")
    .replace(/\[image:[^\]]+\]/gi, "[圖片]")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function stripQuotePrefix(line: string) {
  return line.replace(/^(\s*>+\s*)+/, "").trim();
}

function isSkippableEmailLine(line: string) {
  return !line || /^[-_]{3,}$/.test(line) || /^>+$/.test(line);
}

function splitEmailBody(body: string) {
  const main: string[] = [];
  const quoted: string[] = [];

  for (const rawLine of body.replace(/\r/g, "").split("\n")) {
    const isQuoted = /^\s*>/.test(rawLine);
    const cleaned = cleanEmailLine(isQuoted ? stripQuotePrefix(rawLine) : rawLine);

    if (isSkippableEmailLine(cleaned)) {
      if (!isQuoted && main.length > 0 && main[main.length - 1] !== "") {
        main.push("");
      }
      continue;
    }

    if (isQuoted) {
      quoted.push(cleaned);
    } else {
      main.push(cleaned);
    }
  }

  return {
    main: compactEmailLines(main),
    quoted: compactEmailLines(quoted)
  };
}

function compactEmailLines(lines: string[]) {
  const compacted: string[] = [];

  for (const line of lines) {
    if (!line) {
      if (compacted.length > 0 && compacted[compacted.length - 1] !== "") {
        compacted.push("");
      }
      continue;
    }

    if (compacted[compacted.length - 1] !== line) {
      compacted.push(line);
    }
  }

  while (compacted[0] === "") compacted.shift();
  while (compacted[compacted.length - 1] === "") compacted.pop();
  return compacted;
}

function emailParagraphs(lines: string[]) {
  const paragraphs: string[] = [];
  let current: string[] = [];

  for (const line of lines) {
    if (!line) {
      if (current.length > 0) {
        paragraphs.push(current.join("\n"));
        current = [];
      }
      continue;
    }

    current.push(line);
  }

  if (current.length > 0) {
    paragraphs.push(current.join("\n"));
  }

  return paragraphs;
}

function textBlock(type: "paragraph" | "quote", content: string) {
  return {
    object: "block",
    type,
    [type]: {
      rich_text: [{ type: "text", text: { content } }]
    }
  };
}

function headingBlock(type: "heading_2" | "heading_3", content: string) {
  return {
    object: "block",
    type,
    [type]: {
      rich_text: [{ type: "text", text: { content } }]
    }
  };
}

function emailBodyChildren(message: EmailToNotionMessage) {
  const body = textContent(message.body);
  const attachments = message.attachments?.filter(Boolean) ?? [];
  const children: unknown[] = [];

  if (body) {
    const { main, quoted } = splitEmailBody(body);
    const mainParagraphs = emailParagraphs(main);
    const quotedParagraphs = emailParagraphs(quoted);

    children.push(headingBlock("heading_2", "信件內容"));

    if (mainParagraphs.length > 0) {
      children.push(
        ...mainParagraphs
          .flatMap((paragraph) => splitText(paragraph))
          .slice(0, 40)
          .map((content) => textBlock("paragraph", content))
      );
    } else {
      children.push(textBlock("paragraph", "此封信沒有可讀取的純文字內容。"));
    }

    if (quotedParagraphs.length > 0) {
      children.push(headingBlock("heading_3", "引用紀錄"));
      children.push(
        ...quotedParagraphs
          .flatMap((paragraph) => splitText(paragraph))
          .slice(0, 40)
          .map((content) => textBlock("quote", content))
      );
    }
  }

  if (attachments.length > 0) {
    children.push(headingBlock("heading_3", "附件"));

    children.push({
      object: "block",
      type: "bulleted_list_item",
      bulleted_list_item: {
        rich_text: [{ type: "text", text: { content: attachments.join("\n").slice(0, 2000) } }]
      }
    });
  }

  return children;
}

function getEmailFieldValue(message: EmailToNotionMessage, field: EmailToNotionConfig["mappings"][number]["field"], config: EmailToNotionConfig) {
  switch (field) {
    case "subject":
      return message.subject;
    case "from":
      return message.from;
    case "to":
      return message.to;
    case "cc":
      return message.cc;
    case "receivedAt":
      return message.receivedAt || new Date().toISOString();
    case "body":
      return message.body;
    case "gmailUrl":
      return message.gmailUrl;
    case "attachments":
      return message.attachments?.join("\n");
    case "status":
      return message.status || config.defaultStatus;
    case "category":
      return message.category || config.defaultCategory;
    default:
      return "";
  }
}

function toNotionCreateProperty(property: PropertySummary, value: unknown) {
  const content = textContent(value);

  if (!content && property.type !== "checkbox") {
    return undefined;
  }

  switch (property.type) {
    case "title":
      return { title: [{ type: "text", text: { content: content.slice(0, 2000) } }] };
    case "rich_text":
      return { rich_text: [{ type: "text", text: { content: content.slice(0, 2000) } }] };
    case "url":
      return { url: content };
    case "date": {
      const date = new Date(content);
      if (Number.isNaN(date.getTime())) {
        return undefined;
      }
      return { date: { start: date.toISOString() } };
    }
    case "select":
      return { select: { name: content } };
    case "status":
      return { status: { name: content } };
    case "multi_select":
      return {
        multi_select: content
          .split(/[,，\n]/)
          .map((item) => item.trim())
          .filter(Boolean)
          .map((name) => ({ name }))
      };
    case "checkbox":
      return { checkbox: value === true || content.toLowerCase() === "true" || content === "1" };
    default:
      throw new AppError(`Property "${property.name}" uses unsupported type "${property.type}" for email sync.`, 400);
  }
}

export async function validateEmailToNotionConfig(config: EmailToNotionConfig) {
  if (!config.databaseId?.trim()) {
    throw new AppError("Target Notion database is required.", 400);
  }

  const properties = await getDatabaseProperties(config.databaseId);
  const byName = new Map(properties.map((property) => [property.name, property]));
  const titleMapping = config.mappings.find((mapping) => byName.get(mapping.property)?.type === "title");

  if (!titleMapping) {
    throw new AppError("Map at least one email field to a Notion title property.", 400);
  }

  for (const mapping of config.mappings) {
    if (mapping.field === "body") {
      continue;
    }

    const property = byName.get(mapping.property);
    if (!property) {
      throw new AppError(`Mapped property "${mapping.property}" does not exist.`, 400);
    }

    if (property.type === "people" || property.type === "relation") {
      throw new AppError(`Property "${property.name}" cannot be written from email text yet. Use a text/select/status field instead.`, 400);
    }
  }

  validateMappedOptionDefault(config, byName, "status", config.defaultStatus, "Default status");
  validateMappedOptionDefault(config, byName, "category", config.defaultCategory, "Default category");
}

function validateMappedOptionDefault(
  config: EmailToNotionConfig,
  properties: Map<string, PropertySummary>,
  field: "status" | "category",
  value: string | undefined,
  label: string
) {
  if (!value) {
    return;
  }

  const mapping = config.mappings.find((item) => item.field === field);
  if (!mapping) {
    throw new AppError(`${label} requires a mapped ${field} property.`, 400);
  }

  const property = properties.get(mapping.property);
  if (!property?.options?.length) {
    throw new AppError(`${label} must come from a Notion select, status, or multi-select option.`, 400);
  }

  if (!property.options.includes(value)) {
    throw new AppError(`${label} "${value}" is not an option on "${property.name}".`, 400);
  }
}

export async function createNotionPageFromEmail(config: EmailToNotionConfig, message: EmailToNotionMessage) {
  if (!message.subject?.trim()) {
    throw new AppError("Email subject is required.", 400);
  }

  if (!config.databaseId || config.mappings.length === 0) {
    throw new AppError("Email to Notion is not configured.", 400);
  }

  const properties = await getDatabaseProperties(config.databaseId);
  const byName = new Map(properties.map((property) => [property.name, property]));
  const notionProperties: Record<string, unknown> = {};

  for (const mapping of config.mappings) {
    if (mapping.field === "body") {
      continue;
    }

    const property = byName.get(mapping.property);
    if (!property) {
      throw new AppError(`Mapped property "${mapping.property}" does not exist.`, 400);
    }

    const notionProperty = toNotionCreateProperty(
      property,
      getEmailFieldValue(message, mapping.field, config)
    );

    if (notionProperty) {
      notionProperties[property.name] = notionProperty;
    }
  }

  const page = await notionRequest<{ id: string; url: string }>("/pages", {
    method: "POST",
    body: JSON.stringify({
      parent: { database_id: config.databaseId },
      properties: notionProperties,
      children: emailBodyChildren(message)
    })
  });

  return page;
}

export async function queryDatabasePages(databaseId: string, deadline = Number.POSITIVE_INFINITY): Promise<NotionPage[]> {
  const pages: NotionPage[] = [];
  let startCursor: string | undefined;

  do {
    if (Date.now() > deadline) throw new AppError("Sync time limit reached; keeping the last successful calendar.", 504);
    const data = await notionRequest<{
      results: NotionPage[];
      has_more: boolean;
      next_cursor?: string;
    }>(`/databases/${encodeURIComponent(databaseId)}/query`, {
      method: "POST",
      body: JSON.stringify({
        start_cursor: startCursor,
        page_size: 100
      })
    });

    pages.push(...data.results);
    startCursor = data.has_more ? data.next_cursor : undefined;
  } while (startCursor);

  return pages;
}

function valueFromProperty(property: NotionProperty | undefined, forDisplay = false): unknown {
  if (!property) {
    return "";
  }

  switch (property.type) {
    case "title":
    case "rich_text":
      return plainText(property[property.type]);
    case "select":
    case "status":
      return (property[property.type] as { name?: string } | null)?.name ?? "";
    case "multi_select":
      return Array.isArray(property.multi_select)
        ? property.multi_select.map((item) => (item as { name?: string }).name).filter(Boolean)
        : [];
    case "people":
      return Array.isArray(property.people)
        ? property.people
            .flatMap((person) => {
              const typed = person as { id?: string; name?: string; person?: { email?: string } };
              // IDs and email aliases are useful for filters, but not calendar display.
              if (forDisplay) {
                return [typed.name?.trim() || typed.person?.email?.trim() || "未命名使用者"];
              }
              return [typed.name, typed.person?.email, typed.id].filter(Boolean);
            })
        : [];
    case "relation":
      return Array.isArray(property.relation)
        ? property.relation.map((item) => (item as { id?: string }).id).filter(Boolean)
        : [];
    case "checkbox":
      return Boolean(property.checkbox);
    case "url":
      return typeof property.url === "string" ? property.url : "";
    case "date":
      return property.date as { start?: string; end?: string } | null;
    default:
      return "";
  }
}

function formatValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.join(", ");
  }

  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }

  if (typeof value === "object" && value) {
    const date = value as { start?: string; end?: string };
    return [date.start, date.end].filter(Boolean).join(" - ");
  }

  return String(value ?? "");
}

function hasValue(value: unknown) {
  if (Array.isArray(value)) {
    return value.length > 0;
  }

  if (typeof value === "object" && value) {
    return Boolean((value as { start?: string }).start);
  }

  return value !== undefined && value !== null && value !== "";
}

function normalizedValues(value: unknown) {
  const values = Array.isArray(value) ? value : [value];
  return values.map((item) => formatValue(item).toLocaleLowerCase());
}

function compareDate(value: unknown, filter: FeedFilter) {
  const date = typeof value === "object" && value ? (value as { start?: string }).start : "";
  const target = typeof filter.value === "string" ? filter.value : "";

  if (filter.operator === "is_empty") {
    return !date;
  }

  if (filter.operator === "is_not_empty") {
    return Boolean(date);
  }

  if (!date || !target) {
    return false;
  }

  const actualTime = new Date(date).getTime();
  const targetTime = new Date(target).getTime();

  if (Number.isNaN(actualTime) || Number.isNaN(targetTime)) {
    return false;
  }

  switch (filter.operator) {
    case "before":
      return actualTime < targetTime;
    case "after":
      return actualTime > targetTime;
    case "on_or_before":
      return actualTime <= targetTime;
    case "on_or_after":
      return actualTime >= targetTime;
    default:
      return false;
  }
}

function matchesFilter(page: NotionPage, filter: FeedFilter) {
  const property = page.properties[filter.property];
  const value = valueFromProperty(property);

  if (property?.type === "date") {
    return compareDate(value, filter);
  }

  if (filter.operator === "is_empty") {
    return !hasValue(value);
  }

  if (filter.operator === "is_not_empty") {
    return hasValue(value);
  }

  if (typeof value === "boolean") {
    return filter.operator === "equals" && value === filter.value;
  }

  const target = formatValue(filter.value).toLocaleLowerCase();
  const values = normalizedValues(value);

  switch (filter.operator) {
    case "contains":
      return values.some((item) => item.includes(target));
    case "does_not_contain":
      return values.every((item) => !item.includes(target));
    case "equals":
      return values.some((item) => item === target);
    case "does_not_equal":
      return values.every((item) => item !== target);
    default:
      return true;
  }
}

function pageToEvent(page: NotionPage, feed: CalendarFeed): NotionPageEvent | null {
  const date = valueFromProperty(page.properties[feed.dateProperty]) as {
    start?: string;
    end?: string;
  } | null;

  if (!date?.start) {
    return null;
  }

  const description = feed.descriptionProperties
    .map((propertyName) => {
      const value = valueFromProperty(page.properties[propertyName], true);
      return hasValue(value) ? `${propertyName}: ${formatValue(value)}` : "";
    })
    .filter(Boolean)
    .join("\n");

  return {
    id: page.id,
    url: page.url,
    lastEditedTime: page.last_edited_time,
    title: formatValue(valueFromProperty(page.properties[feed.titleProperty], true)) || "Untitled event",
    location: feed.locationProperty
      ? formatValue(valueFromProperty(page.properties[feed.locationProperty], true))
      : undefined,
    description: [description, `Notion: ${page.url}`].filter(Boolean).join("\n\n"),
    start: date.start,
    end: date.end,
    allDay: !date.start.includes("T")
  };
}

export async function getFeedEvents(feed: CalendarFeed, knownPages?: NotionPage[]) {
  const pages = knownPages ?? await queryDatabasePages(feed.databaseId);
  const matchesFilters = (page: NotionPage) => {
    if (feed.filters.length === 0) {
      return true;
    }

    return feed.filterMode === "or"
      ? feed.filters.some((filter) => matchesFilter(page, filter))
      : feed.filters.every((filter) => matchesFilter(page, filter));
  };

  return pages
    .filter(matchesFilters)
    .map((page) => pageToEvent(page, feed))
    .filter((event): event is NotionPageEvent => Boolean(event));
}
