"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type {
  CalendarFeed,
  CalendarFeedInput,
  FeedFilter,
  FilterOperator,
  NotionPropertyType,
  PropertySummary
} from "@/lib/types";

type DatabaseSummary = {
  id: string;
  title: string;
  url: string;
  lastEditedTime?: string;
};

type RefreshLog = {
  id: string;
  feedId: string;
  feedName: string;
  message: string;
  createdAt: string;
  tone: "success" | "error" | "info";
};

const refreshRates = [
  { label: "1 minute", value: 60 },
  { label: "5 minutes", value: 300 },
  { label: "15 minutes", value: 900 },
  { label: "30 minutes", value: 1800 },
  { label: "1 hour", value: 3600 }
];

const operatorsByType: Record<NotionPropertyType, FilterOperator[]> = {
  title: ["contains", "does_not_contain", "equals", "does_not_equal"],
  rich_text: ["contains", "does_not_contain", "equals", "does_not_equal"],
  url: ["contains", "does_not_contain", "equals", "does_not_equal"],
  select: ["equals", "does_not_equal"],
  status: ["equals", "does_not_equal"],
  multi_select: ["contains", "does_not_contain"],
  people: ["contains", "does_not_contain"],
  relation: ["contains", "does_not_contain"],
  checkbox: ["equals"],
  date: ["before", "after", "on_or_before", "on_or_after", "is_empty", "is_not_empty"]
};

const emptyForm: CalendarFeedInput = {
  name: "",
  databaseId: "",
  refreshRate: 300,
  dateProperty: "",
  titleProperty: "",
  locationProperty: "",
  descriptionProperties: [],
  filters: []
};

function labelize(value: string) {
  return value.replace(/_/g, " ");
}

function normalizeFilterValue(operator: FilterOperator, type?: NotionPropertyType) {
  if (operator === "is_empty" || operator === "is_not_empty") {
    return "";
  }

  if (type === "checkbox") {
    return true;
  }

  return "";
}

function stateClass(state: CalendarFeed["state"]) {
  if (state === "available") {
    return "bg-emerald-50 text-emerald-700 ring-emerald-200";
  }

  if (state === "disabled") {
    return "bg-slate-100 text-slate-600 ring-slate-200";
  }

  return "bg-red-50 text-red-700 ring-red-200";
}

function isLocalUrl(url: string) {
  return url.includes("localhost") || url.includes("127.0.0.1") || url.includes("[::1]");
}

export default function Home() {
  const [databases, setDatabases] = useState<DatabaseSummary[]>([]);
  const [properties, setProperties] = useState<PropertySummary[]>([]);
  const [feeds, setFeeds] = useState<CalendarFeed[]>([]);
  const [form, setForm] = useState<CalendarFeedInput>(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [propertiesLoading, setPropertiesLoading] = useState(false);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [autoNotifyIds, setAutoNotifyIds] = useState<string[]>([]);
  const [refreshLogs, setRefreshLogs] = useState<RefreshLog[]>([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const lastEventCounts = useRef<Record<string, number>>({});

  const propertyByName = useMemo(
    () => new Map(properties.map((property) => [property.name, property])),
    [properties]
  );

  async function api<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    const payload = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(payload.error || "Request failed.");
    }

    return payload as T;
  }

  async function loadInitialData() {
    setLoading(true);
    setError("");

    try {
      const [databasePayload, feedPayload] = await Promise.all([
        api<{ databases: DatabaseSummary[] }>("/api/notion/databases"),
        api<{ feeds: CalendarFeed[] }>("/api/feeds")
      ]);
      setDatabases(databasePayload.databases);
      setFeeds(feedPayload.feeds);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Failed to load data.");
    } finally {
      setLoading(false);
    }
  }

  async function loadProperties(databaseId: string, keepMapping = false) {
    if (!databaseId) {
      setProperties([]);
      return;
    }

    setPropertiesLoading(true);
    setError("");

    try {
      const payload = await api<{ properties: PropertySummary[] }>(
        `/api/notion/databases/${encodeURIComponent(databaseId)}/properties`
      );
      setProperties(payload.properties);

      if (!keepMapping) {
        const date = payload.properties.find((property) => property.type === "date")?.name ?? "";
        const title = payload.properties.find((property) => property.type === "title")?.name ?? "";
        setForm((current) => ({
          ...current,
          dateProperty: date,
          titleProperty: title,
          locationProperty: "",
          descriptionProperties: [],
          filters: []
        }));
      }
    } catch (requestError) {
      setProperties([]);
      setError(requestError instanceof Error ? requestError.message : "Failed to load properties.");
    } finally {
      setPropertiesLoading(false);
    }
  }

  useEffect(() => {
    loadInitialData();
  }, []);

  useEffect(() => {
    if (!autoNotifyIds.length) {
      return;
    }

    const intervals = feeds
      .filter((feed) => autoNotifyIds.includes(feed.id) && !feed.disabled)
      .map((feed) => {
        const interval = Math.max(feed.refreshRate, 60) * 1000;
        return window.setInterval(() => {
          refreshFeed(feed.id, { notify: true });
        }, interval);
      });

    return () => {
      intervals.forEach((interval) => window.clearInterval(interval));
    };
  }, [autoNotifyIds, feeds]);

  function updateForm<K extends keyof CalendarFeedInput>(key: K, value: CalendarFeedInput[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function handleDatabaseChange(databaseId: string) {
    const database = databases.find((item) => item.id === databaseId);
    setForm((current) => ({
      ...current,
      databaseId,
      name: current.name || database?.title || ""
    }));
    loadProperties(databaseId);
  }

  function addFilter() {
    const firstProperty = properties[0];

    if (!firstProperty) {
      return;
    }

    const operator = operatorsByType[firstProperty.type][0];
    const filter: FeedFilter = {
      property: firstProperty.name,
      operator,
      value: normalizeFilterValue(operator, firstProperty.type)
    };

    updateForm("filters", [...form.filters, filter]);
  }

  function updateFilter(index: number, patch: Partial<FeedFilter>) {
    const filters = form.filters.map((filter, currentIndex) => {
      if (currentIndex !== index) {
        return filter;
      }

      const nextFilter = { ...filter, ...patch };
      const property = propertyByName.get(nextFilter.property);

      if (patch.property) {
        const operator = operatorsByType[property?.type ?? "rich_text"][0];
        nextFilter.operator = operator;
        nextFilter.value = normalizeFilterValue(operator, property?.type);
      }

      if (patch.operator) {
        nextFilter.value = normalizeFilterValue(patch.operator, property?.type);
      }

      return nextFilter;
    });

    updateForm("filters", filters);
  }

  function removeFilter(index: number) {
    updateForm(
      "filters",
      form.filters.filter((_, currentIndex) => currentIndex !== index)
    );
  }

  async function saveFeed() {
    setLoading(true);
    setError("");
    setNotice("");

    try {
      const payload = await api<{ feed: CalendarFeed }>(
        editingId ? `/api/feeds/${editingId}` : "/api/feeds",
        {
          method: editingId ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(form)
        }
      );

      setFeeds((current) =>
        editingId
          ? current.map((feed) => (feed.id === editingId ? payload.feed : feed))
          : [payload.feed, ...current]
      );
      setNotice("Calendar feed saved. Copy the URL from My Calendars.");
      setEditingId(null);
      setForm(emptyForm);
      setProperties([]);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Failed to save feed.");
    } finally {
      setLoading(false);
    }
  }

  async function editFeed(feed: CalendarFeed) {
    setEditingId(feed.id);
    setForm({
      name: feed.name,
      databaseId: feed.databaseId,
      refreshRate: feed.refreshRate,
      dateProperty: feed.dateProperty,
      titleProperty: feed.titleProperty,
      locationProperty: feed.locationProperty ?? "",
      descriptionProperties: feed.descriptionProperties,
      filters: feed.filters,
      disabled: feed.disabled
    });
    await loadProperties(feed.databaseId, true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function deleteFeed(feedId: string) {
    if (!window.confirm("Delete this calendar feed?")) {
      return;
    }

    setLoading(true);
    setError("");

    try {
      await api(`/api/feeds/${feedId}`, { method: "DELETE" });
      setFeeds((current) => current.filter((feed) => feed.id !== feedId));

      if (editingId === feedId) {
        setEditingId(null);
        setForm(emptyForm);
        setProperties([]);
      }
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Failed to delete feed.");
    } finally {
      setLoading(false);
    }
  }

  async function copyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setNotice("Calendar URL copied.");
      return;
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = url;
      textarea.setAttribute("readonly", "true");
      textarea.style.position = "fixed";
      textarea.style.left = "-9999px";
      document.body.appendChild(textarea);
      textarea.select();

      const copied = document.execCommand("copy");
      document.body.removeChild(textarea);

      if (copied) {
        setNotice("Calendar URL copied.");
      } else {
        setError("Browser denied clipboard access. Select the Calendar URL field and copy it manually.");
      }
    }
  }

  function addRefreshLog(log: Omit<RefreshLog, "id" | "createdAt">) {
    setRefreshLogs((current) => [
      {
        ...log,
        id: `${log.feedId}-${Date.now()}`,
        createdAt: new Date().toISOString()
      },
      ...current
    ].slice(0, 12));
  }

  function showRefreshNotification(feed: CalendarFeed | undefined, message: string) {
    const title = feed ? `${feed.name} refreshed` : "Calendar feed refreshed";
    addRefreshLog({
      feedId: feed?.id ?? "unknown",
      feedName: feed?.name ?? "Calendar feed",
      message,
      tone: "info"
    });

    if ("Notification" in window && Notification.permission === "granted") {
      new Notification(title, {
        body: message,
        tag: feed?.id ?? "calendar-feed-refresh"
      });
      return;
    }

    setNotice(message);
  }

  async function enableAutoNotify(feedId: string) {
    if (!("Notification" in window)) {
      setAutoNotifyIds((current) =>
        current.includes(feedId) ? current : [...current, feedId]
      );
      setNotice("Auto refresh enabled. This browser does not support desktop notifications, so updates will appear in this page.");
      return;
    }

    if (Notification.permission === "default") {
      const permission = await Notification.requestPermission();

      if (permission !== "granted") {
        setAutoNotifyIds((current) =>
          current.includes(feedId) ? current : [...current, feedId]
        );
        setNotice("Auto refresh enabled. Desktop notifications were not granted, so updates will appear in this page.");
        return;
      }
    }

    if (Notification.permission === "denied") {
      setAutoNotifyIds((current) =>
        current.includes(feedId) ? current : [...current, feedId]
      );
      setNotice("Auto refresh enabled. Browser notifications are blocked, so updates will appear in this page.");
      return;
    }

    setAutoNotifyIds((current) =>
      current.includes(feedId) ? current : [...current, feedId]
    );
    setNotice("Auto refresh notifications enabled while this dashboard is open.");
  }

  function disableAutoNotify(feedId: string) {
    setAutoNotifyIds((current) => current.filter((id) => id !== feedId));
    setNotice("Auto refresh notifications disabled.");
  }

  async function refreshFeed(feedId: string, options?: { notify?: boolean }) {
    setRefreshingId(feedId);
    setError("");

    if (!options?.notify) {
      setNotice("");
    }

    try {
      const payload = await api<{
        feed: CalendarFeed;
        eventCount: number;
        message: string;
      }>(`/api/feeds/${feedId}/refresh`, { method: "POST" });

      if (payload.feed) {
        setFeeds((current) =>
          current.map((feed) => (feed.id === feedId ? payload.feed : feed))
        );
      }

      lastEventCounts.current[feedId] = payload.eventCount;

      if (options?.notify) {
        const feed = payload.feed ?? feeds.find((item) => item.id === feedId);
        showRefreshNotification(feed, payload.message);
      } else {
        const feed = payload.feed ?? feeds.find((item) => item.id === feedId);
        addRefreshLog({
          feedId,
          feedName: feed?.name ?? "Calendar feed",
          message: payload.message,
          tone: "success"
        });
        setNotice(payload.message);
      }
    } catch (requestError) {
      const message =
        requestError instanceof Error ? requestError.message : "Failed to refresh feed.";

      if (options?.notify) {
        showRefreshNotification(feeds.find((feed) => feed.id === feedId), message);
      } else {
        const feed = feeds.find((item) => item.id === feedId);
        addRefreshLog({
          feedId,
          feedName: feed?.name ?? "Calendar feed",
          message,
          tone: "error"
        });
        setError(message);
      }

      await loadInitialData();
    } finally {
      setRefreshingId(null);
    }
  }

  const dateProperties = properties.filter((property) => property.type === "date");
  const titleProperties = properties.filter((property) => property.type === "title");
  const optionalProperties = properties.filter((property) => property.type !== "date");

  return (
    <main className="min-h-screen bg-[#f6f8fb] px-5 py-6 text-slate-900">
      <div className="mx-auto flex max-w-7xl gap-6">
        <aside className="hidden w-56 shrink-0 lg:block">
          <div className="sticky top-6 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-sm font-semibold text-slate-950">Notion Calendar Feed</div>
            <nav className="mt-5 space-y-1 text-sm">
              <a className="block rounded-md bg-blue-50 px-3 py-2 font-medium text-blue-700" href="#settings">
                Calendar Settings
              </a>
              <a className="block rounded-md px-3 py-2 text-slate-600 hover:bg-slate-50" href="#calendars">
                My Calendars
              </a>
            </nav>
          </div>
        </aside>

        <div className="min-w-0 flex-1 space-y-5">
          <header className="flex flex-col gap-3 border-b border-slate-200 pb-5 md:flex-row md:items-end md:justify-between">
            <div>
              <p className="text-sm font-medium text-blue-700">Notion Cafe x Calendar</p>
              <h1 className="mt-1 text-3xl font-semibold tracking-normal text-slate-950">
                Calendar Feed Settings
              </h1>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">
                Choose a Notion database, map event fields, add filters, then subscribe to the generated iCal URL in Google Calendar or Apple Calendar.
              </p>
            </div>
            <button
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-300"
              disabled={loading}
              onClick={() => {
                setEditingId(null);
                setForm(emptyForm);
                setProperties([]);
                setNotice("");
                setError("");
              }}
              type="button"
            >
              New Calendar Feed
            </button>
          </header>

          {error ? (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          ) : null}
          {notice ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
              {notice}
            </div>
          ) : null}

          {refreshLogs.length ? (
            <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
                <h2 className="text-base font-semibold text-slate-950">Refresh Activity</h2>
                <button
                  className="rounded-md border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                  onClick={() => setRefreshLogs([])}
                  type="button"
                >
                  Clear
                </button>
              </div>
              <div className="divide-y divide-slate-100">
                {refreshLogs.map((log) => (
                  <div className="grid gap-1 px-5 py-3 text-sm md:grid-cols-[180px_1fr_auto]" key={log.id}>
                    <div className="font-medium text-slate-900">{log.feedName}</div>
                    <div
                      className={
                        log.tone === "error"
                          ? "text-red-700"
                          : log.tone === "success"
                            ? "text-emerald-700"
                            : "text-slate-600"
                      }
                    >
                      {log.message}
                    </div>
                    <div className="text-xs text-slate-500">
                      {new Date(log.createdAt).toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          <section id="settings" className="rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-semibold text-slate-950">
                {editingId ? "Edit Calendar Feed" : "General Settings"}
              </h2>
            </div>

            <div className="grid gap-6 p-5">
              <div className="grid gap-4 md:grid-cols-3">
                <label className="grid gap-2 text-sm">
                  <span className="font-medium text-slate-700">Notion Database</span>
                  <select
                    className="h-10 rounded-md border border-slate-300 bg-white px-3 text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                    value={form.databaseId}
                    onChange={(event) => handleDatabaseChange(event.target.value)}
                  >
                    <option value="">{loading ? "Loading..." : "Select database"}</option>
                    {databases.map((database) => (
                      <option key={database.id} value={database.id}>
                        {database.title}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="grid gap-2 text-sm">
                  <span className="font-medium text-slate-700">Calendar Name</span>
                  <input
                    className="h-10 rounded-md border border-slate-300 px-3 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                    placeholder="Toast"
                    value={form.name}
                    onChange={(event) => updateForm("name", event.target.value)}
                  />
                </label>

                <label className="grid gap-2 text-sm">
                  <span className="font-medium text-slate-700">Refresh Rate</span>
                  <select
                    className="h-10 rounded-md border border-slate-300 bg-white px-3 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                    value={form.refreshRate}
                    onChange={(event) => updateForm("refreshRate", Number(event.target.value))}
                  >
                    {refreshRates.map((rate) => (
                      <option key={rate.value} value={rate.value}>
                        {rate.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="border-t border-slate-200 pt-5">
                <h3 className="text-sm font-semibold text-slate-950">Property Settings</h3>
                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  <label className="grid gap-2 text-sm">
                    <span className="font-medium text-slate-700">Date property *</span>
                    <select
                      className="h-10 rounded-md border border-slate-300 bg-white px-3 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                      disabled={!properties.length || propertiesLoading}
                      value={form.dateProperty}
                      onChange={(event) => updateForm("dateProperty", event.target.value)}
                    >
                      <option value="">Select date field</option>
                      {dateProperties.map((property) => (
                        <option key={property.name} value={property.name}>
                          {property.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="grid gap-2 text-sm">
                    <span className="font-medium text-slate-700">Title property *</span>
                    <select
                      className="h-10 rounded-md border border-slate-300 bg-white px-3 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                      disabled={!properties.length || propertiesLoading}
                      value={form.titleProperty}
                      onChange={(event) => updateForm("titleProperty", event.target.value)}
                    >
                      <option value="">Select title field</option>
                      {titleProperties.map((property) => (
                        <option key={property.name} value={property.name}>
                          {property.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="grid gap-2 text-sm">
                    <span className="font-medium text-slate-700">Location property</span>
                    <select
                      className="h-10 rounded-md border border-slate-300 bg-white px-3 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                      disabled={!properties.length || propertiesLoading}
                      value={form.locationProperty}
                      onChange={(event) => updateForm("locationProperty", event.target.value)}
                    >
                      <option value="">None</option>
                      {optionalProperties.map((property) => (
                        <option key={property.name} value={property.name}>
                          {property.name} ({property.type})
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="grid gap-2 text-sm">
                    <span className="font-medium text-slate-700">Description properties</span>
                    <div className="max-h-36 overflow-auto rounded-md border border-slate-300 bg-white p-2">
                      {optionalProperties.length ? (
                        optionalProperties.map((property) => (
                          <label
                            className="flex items-center gap-2 rounded px-2 py-1.5 text-slate-700 hover:bg-slate-50"
                            key={property.name}
                          >
                            <input
                              checked={form.descriptionProperties.includes(property.name)}
                              onChange={(event) => {
                                updateForm(
                                  "descriptionProperties",
                                  event.target.checked
                                    ? [...form.descriptionProperties, property.name]
                                    : form.descriptionProperties.filter((name) => name !== property.name)
                                );
                              }}
                              type="checkbox"
                            />
                            <span>{property.name}</span>
                            <span className="text-xs text-slate-400">{property.type}</span>
                          </label>
                        ))
                      ) : (
                        <div className="px-2 py-3 text-slate-500">
                          {propertiesLoading ? "Loading properties..." : "Select a database first."}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <div className="border-t border-slate-200 pt-5">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold text-slate-950">Filter Settings</h3>
                  <button
                    className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-400"
                    disabled={!properties.length}
                    onClick={addFilter}
                    type="button"
                  >
                    Add additional filter
                  </button>
                </div>

                <div className="mt-4 space-y-3">
                  {form.filters.length ? (
                    form.filters.map((filter, index) => {
                      const property = propertyByName.get(filter.property);
                      const operators = operatorsByType[property?.type ?? "rich_text"];
                      const needsValue = filter.operator !== "is_empty" && filter.operator !== "is_not_empty";

                      return (
                        <div
                          className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 md:grid-cols-[64px_1fr_1fr_1fr_auto]"
                          key={`${filter.property}-${index}`}
                        >
                          <div className="flex items-center text-sm font-medium text-slate-600">Where</div>
                          <select
                            className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                            value={filter.property}
                            onChange={(event) => updateFilter(index, { property: event.target.value })}
                          >
                            {properties.map((item) => (
                              <option key={item.name} value={item.name}>
                                {item.name}
                              </option>
                            ))}
                          </select>
                          <select
                            className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                            value={filter.operator}
                            onChange={(event) =>
                              updateFilter(index, { operator: event.target.value as FilterOperator })
                            }
                          >
                            {operators.map((operator) => (
                              <option key={operator} value={operator}>
                                {labelize(operator)}
                              </option>
                            ))}
                          </select>
                          {needsValue ? (
                            property?.type === "checkbox" ? (
                              <select
                                className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                                value={String(filter.value)}
                                onChange={(event) =>
                                  updateFilter(index, { value: event.target.value === "true" })
                                }
                              >
                                <option value="true">true</option>
                                <option value="false">false</option>
                              </select>
                            ) : property?.type === "date" ? (
                              <input
                                className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                                type="date"
                                value={String(filter.value)}
                                onChange={(event) => updateFilter(index, { value: event.target.value })}
                              />
                            ) : property?.options?.length ? (
                              <select
                                className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                                value={String(filter.value)}
                                onChange={(event) => updateFilter(index, { value: event.target.value })}
                              >
                                <option value="">Select value</option>
                                {property.options.map((option) => (
                                  <option key={option} value={option}>
                                    {option}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                                placeholder="Toast"
                                value={String(filter.value)}
                                onChange={(event) => updateFilter(index, { value: event.target.value })}
                              />
                            )
                          ) : (
                            <div className="h-10 rounded-md border border-dashed border-slate-300 bg-white px-3 py-2 text-sm text-slate-400">
                              No value
                            </div>
                          )}
                          <button
                            className="rounded-md border border-red-200 px-3 py-2 text-sm font-medium text-red-600 hover:bg-red-50"
                            onClick={() => removeFilter(index)}
                            type="button"
                          >
                            Delete
                          </button>
                        </div>
                      );
                    })
                  ) : (
                    <div className="rounded-lg border border-dashed border-slate-300 px-4 py-6 text-sm text-slate-500">
                      No filters. Use this for all events, or add filters like person contains Toast, category equals all hands, or status does not equal canceled.
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-3 border-t border-slate-200 pt-5 sm:flex-row sm:items-center sm:justify-between">
                <label className="flex items-center gap-2 text-sm text-slate-600">
                  <input
                    checked={Boolean(form.disabled)}
                    onChange={(event) => updateForm("disabled", event.target.checked)}
                    type="checkbox"
                  />
                  Disable this feed
                </label>
                <div className="flex gap-3">
                  {editingId ? (
                    <button
                      className="rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                      onClick={() => {
                        setEditingId(null);
                        setForm(emptyForm);
                        setProperties([]);
                      }}
                      type="button"
                    >
                      Cancel
                    </button>
                  ) : null}
                  <button
                    className="rounded-md bg-blue-600 px-5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-300"
                    disabled={loading || propertiesLoading}
                    onClick={saveFeed}
                    type="button"
                  >
                    Save
                  </button>
                </div>
              </div>
            </div>
          </section>

          <section id="calendars" className="rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-semibold text-slate-950">My Calendars</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-5 py-3 font-semibold">Name</th>
                    <th className="px-5 py-3 font-semibold">State</th>
                    <th className="px-5 py-3 font-semibold">Notion Database</th>
                    <th className="px-5 py-3 font-semibold">Calendar URL</th>
                    <th className="px-5 py-3 font-semibold">Last Updated</th>
                    <th className="px-5 py-3 font-semibold">Refresh</th>
                    <th className="px-5 py-3 font-semibold">Notify</th>
                    <th className="px-5 py-3 font-semibold">Edit</th>
                    <th className="px-5 py-3 font-semibold">Delete</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {feeds.length ? (
                    feeds.map((feed) => {
                      const database = databases.find((item) => item.id === feed.databaseId);

                      return (
                        <tr key={feed.id} className="align-middle">
                          <td className="px-5 py-4 font-medium text-slate-950">{feed.name}</td>
                          <td className="px-5 py-4">
                            <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${stateClass(feed.state)}`}>
                              {feed.state === "available" ? "Available" : feed.state === "disabled" ? "Disabled" : "Error"}
                            </span>
                            {feed.errorMessage ? (
                              <div className="mt-1 max-w-48 text-xs text-red-600">{feed.errorMessage}</div>
                            ) : null}
                          </td>
                          <td className="px-5 py-4 text-slate-600">
                            {database?.title ?? feed.databaseId}
                          </td>
                          <td className="px-5 py-4">
                            <div className="min-w-80">
                              <div className="flex items-center gap-2">
                                <input
                                  className="h-9 min-w-0 flex-1 rounded-md border border-slate-300 bg-slate-50 px-3 text-xs text-slate-600"
                                  readOnly
                                  value={feed.calendarUrl}
                                />
                                <button
                                  className="rounded-md border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                                  onClick={() => copyUrl(feed.calendarUrl)}
                                  type="button"
                                >
                                  Copy
                                </button>
                              </div>
                              {isLocalUrl(feed.calendarUrl) ? (
                                <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800">
                                  Google / Apple Calendar cannot fetch localhost URLs. Deploy this app or use a public tunnel, then set NEXT_PUBLIC_BASE_URL to that public HTTPS URL.
                                </div>
                              ) : null}
                            </div>
                          </td>
                          <td className="px-5 py-4 text-slate-600">
                            {feed.lastUpdated ? new Date(feed.lastUpdated).toLocaleString() : "Never"}
                          </td>
                          <td className="px-5 py-4">
                            <button
                              className="rounded-md border border-blue-200 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:text-blue-300"
                              disabled={refreshingId === feed.id || feed.disabled}
                              onClick={() => refreshFeed(feed.id)}
                              type="button"
                            >
                              {refreshingId === feed.id ? "Refreshing..." : "Refresh"}
                            </button>
                          </td>
                          <td className="px-5 py-4">
                            <button
                              className={`rounded-md border px-3 py-2 text-xs font-semibold disabled:cursor-not-allowed ${
                                autoNotifyIds.includes(feed.id)
                                  ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                                  : "border-slate-300 text-slate-700 hover:bg-slate-50"
                              }`}
                              disabled={feed.disabled}
                              onClick={() =>
                                autoNotifyIds.includes(feed.id)
                                  ? disableAutoNotify(feed.id)
                                  : enableAutoNotify(feed.id)
                              }
                              type="button"
                            >
                              {autoNotifyIds.includes(feed.id) ? "Notify On" : "Notify Off"}
                            </button>
                            {autoNotifyIds.includes(feed.id) ? (
                              <div className="mt-1 text-xs text-slate-500">
                                Every {refreshRates.find((rate) => rate.value === feed.refreshRate)?.label ?? `${feed.refreshRate}s`}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-5 py-4">
                            <button
                              className="rounded-md border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                              onClick={() => editFeed(feed)}
                              type="button"
                            >
                              Edit
                            </button>
                          </td>
                          <td className="px-5 py-4">
                            <button
                              className="rounded-md border border-red-200 px-3 py-2 text-xs font-semibold text-red-600 hover:bg-red-50"
                              onClick={() => deleteFeed(feed.id)}
                              type="button"
                            >
                              Delete calendar
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td className="px-5 py-10 text-center text-slate-500" colSpan={9}>
                        No calendar feeds yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
