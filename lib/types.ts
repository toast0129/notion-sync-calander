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

export type CalendarFeedInput = {
  name: string;
  databaseId: string;
  refreshRate: number;
  dateProperty: string;
  titleProperty: string;
  locationProperty?: string;
  descriptionProperties: string[];
  filters: FeedFilter[];
  disabled?: boolean;
};

export type CalendarFeed = CalendarFeedInput & {
  id: string;
  state: FeedState;
  errorMessage?: string;
  calendarUrl: string;
  lastUpdated?: string;
  createdAt: string;
  updatedAt: string;
};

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
