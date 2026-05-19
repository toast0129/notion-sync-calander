import { AppError, requireNotionToken } from "./env";
import type {
  CalendarFeed,
  DatabaseSummary,
  FeedFilter,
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

async function notionRequest<T>(path: string, init?: RequestInit): Promise<T> {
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

      throw new AppError(data.message || "Notion API request failed.", response.status);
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

export async function validateFeedSettings(feed: CalendarFeed | Omit<CalendarFeed, "id" | "state" | "calendarUrl" | "createdAt" | "updatedAt">) {
  const properties = await getDatabaseProperties(feed.databaseId);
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

async function queryDatabasePages(
  databaseId: string,
  datePropertyName: string
): Promise<NotionPage[]> {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1))
    .toISOString()
    .slice(0, 10);
  const monthEnd = new Date(Date.UTC(now.getFullYear(), now.getMonth() + 1, 0))
    .toISOString()
    .slice(0, 10);

  const pages: NotionPage[] = [];
  let startCursor: string | undefined;

  do {
    const data = await notionRequest<{
      results: NotionPage[];
      has_more: boolean;
      next_cursor?: string;
    }>(`/databases/${encodeURIComponent(databaseId)}/query`, {
      method: "POST",
      body: JSON.stringify({
        start_cursor: startCursor,
        page_size: 100,
        filter: {
          and: [
            {
              property: datePropertyName,
              date: { on_or_after: monthStart }
            },
            {
              property: datePropertyName,
              date: { on_or_before: monthEnd }
            }
          ]
        }
      })
    });

    pages.push(...data.results);
    startCursor = data.has_more ? data.next_cursor : undefined;
  } while (startCursor);

  return pages;
}

function valueFromProperty(property: NotionProperty | undefined): unknown {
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
      const value = valueFromProperty(page.properties[propertyName]);
      return hasValue(value) ? `${propertyName}: ${formatValue(value)}` : "";
    })
    .filter(Boolean)
    .join("\n");

  return {
    id: page.id,
    url: page.url,
    lastEditedTime: page.last_edited_time,
    title: formatValue(valueFromProperty(page.properties[feed.titleProperty])) || "Untitled event",
    location: feed.locationProperty
      ? formatValue(valueFromProperty(page.properties[feed.locationProperty]))
      : undefined,
    description: [description, `Notion: ${page.url}`].filter(Boolean).join("\n\n"),
    start: date.start,
    end: date.end,
    allDay: !date.start.includes("T")
  };
}

export async function getFeedEvents(feed: CalendarFeed) {
  const pages = await queryDatabasePages(feed.databaseId, feed.dateProperty);

  return pages
    .filter((page) => feed.filters.every((filter) => matchesFilter(page, filter)))
    .map((page) => pageToEvent(page, feed))
    .filter((event): event is NotionPageEvent => Boolean(event));
}