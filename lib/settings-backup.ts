import type { CalendarFeed, FeedFilter, FilterOperator } from "./types";

export const BACKUP_KEY = "notion-calendar:settings:v1";
export const PREVIOUS_BACKUP_KEY = `${BACKUP_KEY}:previous`;
export const MAX_BACKUP_BYTES = 1024 * 1024;
export type SettingsBackup = {
  format: "notion-calendar-settings";
  version: 1;
  sourceOrigin: string;
  savedAt: string;
  feeds: CalendarFeed[];
};
type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;
const operators = new Set<FilterOperator>(["contains", "does_not_contain", "equals", "does_not_equal", "before", "after", "on_or_before", "on_or_after", "is_empty", "is_not_empty"]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function invalid(): never { throw new Error("設定備份格式不正確，請選擇由本網站匯出的 JSON 檔案。"); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function text(value: unknown, optional = false): string {
  if (optional && value === undefined) return "";
  if (typeof value !== "string" || value.length > 2048 || (!optional && !value.trim())) return invalid();
  return value;
}
function date(value: unknown): string {
  const result = text(value);
  if (!Number.isFinite(Date.parse(result))) return invalid();
  return result;
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > 100) return invalid();
  return value;
}

export function parseSettingsBackup(value: unknown): SettingsBackup {
  const input = object(typeof value === "string" ? JSON.parse(value) : value);
  if (input.format !== "notion-calendar-settings" || input.version !== 1) return invalid();
  const sourceOrigin = text(input.sourceOrigin);
  const origin = new URL(sourceOrigin);
  if (!["http:", "https:"].includes(origin.protocol) || origin.origin !== sourceOrigin) return invalid();
  const ids = new Set<string>();
  const feeds = list(input.feeds).map(value => {
    const feed = object(value);
    const id = text(feed.id);
    if (!uuid.test(id) || ids.has(id)) return invalid();
    ids.add(id);
    const calendarUrl = text(feed.calendarUrl);
    if (calendarUrl !== `${sourceOrigin}/api/calendar-feed/${id}.ics`) return invalid();
    if (typeof feed.refreshRate !== "number" || ![300, 900, 1800, 3600].includes(feed.refreshRate)) return invalid();
    if (feed.filterMode !== undefined && feed.filterMode !== "and" && feed.filterMode !== "or") return invalid();
    if (feed.disabled !== undefined && typeof feed.disabled !== "boolean") return invalid();
    const disabled = feed.disabled === true;
    const filters = list(feed.filters).map(value => {
      const filter = object(value);
      if (!operators.has(filter.operator as FilterOperator) || (typeof filter.value !== "string" && typeof filter.value !== "boolean")) return invalid();
      return { property: text(filter.property), operator: filter.operator as FilterOperator,
        value: typeof filter.value === "boolean" ? filter.value : text(filter.value, true) } satisfies FeedFilter;
    });
    // Pick settings explicitly: tokens, event contents and stale sync states are
    // never persisted or accepted from an uploaded backup.
    return {
      id, name: text(feed.name), databaseId: text(feed.databaseId), calendarUrl,
      refreshRate: feed.refreshRate, dateProperty: text(feed.dateProperty), titleProperty: text(feed.titleProperty),
      locationProperty: text(feed.locationProperty, true) || undefined,
      descriptionProperties: list(feed.descriptionProperties).map(value => text(value)), filters,
      filterMode: feed.filterMode === "or" ? "or" as const : "and" as const, disabled,
      state: disabled ? "disabled" as const : "available" as const,
      createdAt: date(feed.createdAt), updatedAt: date(feed.updatedAt)
    };
  });
  const backup = { format: "notion-calendar-settings" as const, version: 1 as const, sourceOrigin, savedAt: date(input.savedAt), feeds };
  if (new TextEncoder().encode(JSON.stringify(backup)).length > MAX_BACKUP_BYTES) throw new Error("備份檔案不得超過 1 MB。");
  return backup;
}

export function createSettingsBackup(feeds: CalendarFeed[], sourceOrigin: string): SettingsBackup {
  return parseSettingsBackup({ format: "notion-calendar-settings", version: 1, sourceOrigin, savedAt: new Date().toISOString(), feeds });
}

export function readBrowserBackup(storage: Storage, origin: string, previous = false): SettingsBackup | null {
  const raw = storage.getItem(previous ? PREVIOUS_BACKUP_KEY : BACKUP_KEY);
  if (!raw) return null;
  const backup = parseSettingsBackup(raw);
  if (backup.sourceOrigin !== origin) throw new Error("備份來自不同網站，未自動載入。");
  return backup;
}

export function saveBrowserBackup(storage: Storage, backup: SettingsBackup): SettingsBackup {
  const clean = parseSettingsBackup(backup);
  let old: SettingsBackup | null = null;
  // A damaged old copy must not prevent saving a valid successful response.
  try { old = readBrowserBackup(storage, clean.sourceOrigin); } catch { /* replace only with verified data */ }
  if (old && JSON.stringify(old.feeds) === JSON.stringify(clean.feeds)) return old;
  if (old) storage.setItem(PREVIOUS_BACKUP_KEY, JSON.stringify(old));
  storage.setItem(BACKUP_KEY, JSON.stringify(clean));
  return clean;
}

function settingsKey(feed: CalendarFeed) {
  return JSON.stringify([feed.name, feed.databaseId, feed.calendarUrl, feed.refreshRate, feed.dateProperty,
    feed.titleProperty, feed.locationProperty ?? "", feed.descriptionProperties, feed.filters, feed.filterMode ?? "and", Boolean(feed.disabled)]);
}

export function planSettingsRestore(current: CalendarFeed[], backup: SettingsBackup) {
  const existing = new Map(current.map(feed => [feed.id, feed]));
  const added: CalendarFeed[] = [], conflicts: string[] = [];
  let skipped = 0;
  for (const feed of backup.feeds) {
    const match = existing.get(feed.id);
    if (!match) added.push({ ...feed, updatedAt: new Date().toISOString() });
    else if (settingsKey(match) !== settingsKey(feed)) conflicts.push(feed.name);
    else skipped++;
  }
  return { feeds: [...current, ...added], added, skipped, conflicts };
}
