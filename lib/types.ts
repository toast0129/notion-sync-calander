export type FeedState = "available" | "error" | "disabled";

export type NotionPropertyType =
  | "title"
  | "date"
  | "rich_text"
  | "select"
  | "multi_select"
  | "people"
  | "relation"
  | "status"
  | "checkbox"
  | "url";

export type FilterOperator =
  | "contains"
  | "does_not_contain"
  | "equals"
  | "does_not_equal"
  | "before"
  | "after"
  | "on_or_before"
  | "on_or_after"
  | "is_empty"
  | "is_not_empty";

export type FeedFilter = {
  property: string;
  operator: FilterOperator;
  value: string | boolean;
};

export type FilterMode = "and" | "or";

export type CalendarFeedInput = {
  name: string;
  databaseId: string;
  refreshRate: number;
  dateProperty: string;
  titleProperty: string;
  locationProperty?: string;
  descriptionProperties: string[];
  filters: FeedFilter[];
  filterMode?: FilterMode;
  disabled?: boolean;
};

export type CalendarFeed = CalendarFeedInput & {
  id: string;
  state: FeedState;
  errorMessage?: string;
  calendarUrl: string;
  lastUpdated?: string;
  lastAttemptAt?: string;
  nextSyncAt?: string;
  eventCount?: number;
  syncDelayed?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type FeedSnapshot = {
  version: string;
  contentHash?: string;
  contentChangedAt?: string;
  lastLoggedAt?: string;
  calendar?: string;
  eventCount?: number;
  lastSuccessAt?: string;
  lastAttemptAt: string;
  nextSyncAt: string;
  errorMessage?: string;
};

export type SyncLog = {
  id: string;
  feedName: string;
  time: string;
  status: "success" | "error";
  source: "scheduled" | "manual" | "subscription";
  eventCount?: number;
  message?: string;
};

export type SchedulerStatus = {
  lastStartedAt?: string;
  lastFinishedAt?: string;
  errorMessage?: string;
};

export type FeedSyncStatus = Pick<CalendarFeed, "id" | "state" | "errorMessage" | "lastUpdated" | "lastAttemptAt" | "nextSyncAt" | "eventCount" | "syncDelayed">;

export type DatabaseSummary = {
  id: string;
  title: string;
  url: string;
  lastEditedTime?: string;
};

export type PropertySummary = {
  name: string;
  type: NotionPropertyType;
  options?: string[];
};

export type NotionPageEvent = {
  id: string;
  url: string;
  lastEditedTime: string;
  title: string;
  location?: string;
  description: string;
  start: string;
  end?: string;
  allDay: boolean;
};

export type EmailToNotionField =
  | "subject"
  | "from"
  | "to"
  | "cc"
  | "receivedAt"
  | "body"
  | "gmailUrl"
  | "attachments"
  | "status"
  | "category";

export type EmailToNotionMapping = {
  field: EmailToNotionField;
  property: string;
};

export type EmailToNotionConfig = {
  enabled: boolean;
  databaseId: string;
  mappings: EmailToNotionMapping[];
  defaultStatus?: string;
  defaultCategory?: string;
  updatedAt?: string;
};

export type EmailToNotionMessage = {
  subject: string;
  from?: string;
  to?: string;
  cc?: string;
  receivedAt?: string;
  body?: string;
  gmailUrl?: string;
  attachments?: string[];
  status?: string;
  category?: string;
};
