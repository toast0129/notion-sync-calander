"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import SettingsBackupPanel, { FeedSettingsDetails } from "./settings-backup-panel";
import { createSettingsBackup, readBrowserBackup, saveBrowserBackup, type SettingsBackup } from "@/lib/settings-backup";
import type {
  CalendarFeed,
  CalendarFeedInput,
  DatabaseSummary,
  FeedFilter,
  FeedSyncStatus,
  FilterOperator,
  NotionPropertyType,
  PropertySummary,
  SchedulerStatus,
  SyncLog
} from "@/lib/types";

const refreshRates = [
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
  filters: [],
  filterMode: "and"
};

function labelize(value: string) {
  return value.replace(/_/g, " ");
}

function normalizeFilterValue(operator: FilterOperator, type?: NotionPropertyType) {
  if (operator === "is_empty" || operator === "is_not_empty") return "";
  if (type === "checkbox") return true;
  return "";
}

function stateClass(state: CalendarFeed["state"]) {
  if (state === "available") return "status-available";
  if (state === "disabled") return "status-disabled";
  return "status-error";
}

function isLocalUrl(url: string) {
  return url.includes("localhost") || url.includes("127.0.0.1") || url.includes("[::1]");
}

function formatTime(iso?: string | null) {
  if (!iso) return "--";

  return new Date(iso).toLocaleString("zh-TW", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

export default function Home() {
  const [databases, setDatabases] = useState<DatabaseSummary[]>([]);
  const [properties, setProperties] = useState<PropertySummary[]>([]);
  const [feeds, setFeeds] = useState<CalendarFeed[]>([]);
  const [form, setForm] = useState<CalendarFeedInput>(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [propertiesLoading, setPropertiesLoading] = useState(false);
  const [refreshingIds, setRefreshingIds] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [pageLoadTime, setPageLoadTime] = useState("");
  const [lastRefreshTime, setLastRefreshTime] = useState<string | null>(null);
  const [syncLogs, setSyncLogs] = useState<SyncLog[]>([]);
  const [now, setNow] = useState("");
  const statusRequest = useRef(false);
  const settingsRevision = useRef("");
  const currentSettings = useRef<CalendarFeed[]>([]);
  const activityVisible = useRef(false);
  const activityRequest = useRef(false);
  const [activityLoaded, setActivityLoaded] = useState(false);
  const [activityError, setActivityError] = useState("");
  const quotaBlocked = useRef(false);
  const [scheduler, setScheduler] = useState<SchedulerStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [settingsBackup, setSettingsBackup] = useState<SettingsBackup | null>(null);
  const [previousBackup, setPreviousBackup] = useState<SettingsBackup | null>(null);
  const backupRef = useRef<SettingsBackup | null>(null);
  const [backupError, setBackupError] = useState("");
  const [backupMode, setBackupMode] = useState(false);
  const [serverAvailable, setServerAvailable] = useState(false);

  useEffect(() => {
    const initialTime = new Date().toISOString();
    setPageLoadTime(initialTime);
    setNow(initialTime);
    try {
      const backup = readBrowserBackup(window.localStorage, window.location.origin);
      backupRef.current = backup;
      setSettingsBackup(backup);
      setPreviousBackup(readBrowserBackup(window.localStorage, window.location.origin, true));
    } catch { setBackupError("無法讀取瀏覽器備份。成功載入網站後，可下載 JSON 檔案另外保存。"); }

    const timer = setInterval(() => setNow(new Date().toISOString()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const poll = () => {
      if (document.visibilityState !== "visible" || quotaBlocked.current) return;
      void loadSyncStatus().catch(() => { if (!quotaBlocked.current) setStatusError("無法取得最新同步狀態，畫面可能不是最新資料。"); });
      if (activityVisible.current) void loadActivity();
    };
    const timer = setInterval(poll, 60000);
    const onVisible = () => { if (!quotaBlocked.current) poll(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, []);

  useEffect(() => {
    const section = document.getElementById("activity");
    if (!section) return;
    const observer = new IntersectionObserver(([entry]) => {
      activityVisible.current = entry.isIntersecting;
      if (entry.isIntersecting && !quotaBlocked.current) void loadActivity();
    });
    observer.observe(section);
    return () => observer.disconnect();
  }, []);

  const propertyByName = useMemo(
    () => new Map(properties.map((property) => [property.name, property])),
    [properties]
  );

  const dateProperties = properties.filter((property) => property.type === "date");
  const titleProperties = properties.filter((property) => property.type === "title");
  const optionalProperties = properties.filter((property) => property.type !== "date");
  const activeFeeds = feeds.filter((feed) => !feed.disabled);

  function backupSettings(records: CalendarFeed[]) {
    try {
      const fresh = createSettingsBackup(records, window.location.origin);
      backupRef.current = fresh;
      setSettingsBackup(fresh);
      try {
        const saved = saveBrowserBackup(window.localStorage, fresh);
        backupRef.current = saved;
        setSettingsBackup(saved);
        setPreviousBackup(readBrowserBackup(window.localStorage, window.location.origin, true));
        setBackupError("");
      } catch { setBackupError("瀏覽器無法儲存自動備份，請按「下載設定備份」另外保存。目前副本只保留在這個分頁。"); }
    } catch { setBackupError("本次設定無法建立備份，請重新載入後再試。原備份仍保留。"); }
  }

  async function api<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (payload.code === "STORAGE_QUOTA_EXCEEDED") {
        quotaBlocked.current = true;
        setStatusError(payload.error);
      }
      throw new Error(payload.error || "Request failed.");
    }
    return payload as T;
  }

  async function loadSyncStatus() {
    if (statusRequest.current) return;
    statusRequest.current = true;
    try {
      const payload = await api<{ revision: string; settings?: CalendarFeed[]; statuses: FeedSyncStatus[]; scheduler: SchedulerStatus | null }>(`/api/feeds?view=status&revision=${encodeURIComponent(settingsRevision.current)}`, { cache: "no-store" });
      if (payload.settings) {
        currentSettings.current = payload.settings;
        backupSettings(payload.settings);
      }
      settingsRevision.current = payload.revision;
      const statuses = new Map(payload.statuses.map(status => [status.id, status]));
      const records = currentSettings.current.map(feed => {
        const status = statuses.get(feed.id);
        return { ...feed, ...status, errorMessage: status?.errorMessage, lastUpdated: status?.lastUpdated,
          lastAttemptAt: status?.lastAttemptAt, nextSyncAt: status?.nextSyncAt, eventCount: status?.eventCount };
      });
      setFeeds(records);
      setScheduler(payload.scheduler);
      setServerAvailable(true);
      setBackupMode(false);
      setStatusError("");
      const times = records.map(feed => feed.lastUpdated).filter((value): value is string => Boolean(value));
      setLastRefreshTime(times.sort().at(-1) ?? null);
    } catch (error) {
      setServerAvailable(false);
      setBackupMode(Boolean(backupRef.current));
      if (backupRef.current) setFeeds(backupRef.current.feeds);
      setStatusError(error instanceof Error ? error.message : "無法取得最新同步狀態。");
      throw error;
    } finally { statusRequest.current = false; }
  }

  async function loadActivity() {
    if (activityRequest.current || quotaBlocked.current) return;
    activityRequest.current = true;
    try {
      const payload = await api<{ logs: SyncLog[] }>("/api/activity", { cache: "no-store" });
      setSyncLogs(payload.logs);
      setActivityLoaded(true);
      setActivityError("");
    } catch (error) { setActivityError(error instanceof Error ? error.message : "無法取得同步記錄。"); }
    finally { activityRequest.current = false; }
  }

  async function loadInitialData() {
    quotaBlocked.current = false;
    settingsRevision.current = "";
    setLoading(true);
    setError("");
    try {
      await loadSyncStatus();
      const databasePayload = await api<{ databases: DatabaseSummary[] }>("/api/notion/databases");
      setDatabases(databasePayload.databases);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load data.");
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
    } catch (e) {
      setProperties([]);
      setError(e instanceof Error ? e.message : "Failed to load properties.");
    } finally {
      setPropertiesLoading(false);
    }
  }

  useEffect(() => {
    loadInitialData();
  }, []);

  function updateForm<K extends keyof CalendarFeedInput>(key: K, value: CalendarFeedInput[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function startNewFeed() {
    setEditingId(null);
    setForm(emptyForm);
    setProperties([]);
    setNotice("");
    setError("");
    document.getElementById("settings")?.scrollIntoView({ behavior: "smooth", block: "start" });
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
    const first = properties[0];
    if (!first) return;
    const operator = operatorsByType[first.type][0];
    updateForm("filters", [
      ...form.filters,
      {
        property: first.name,
        operator,
        value: normalizeFilterValue(operator, first.type)
      }
    ]);
  }

  function updateFilter(index: number, patch: Partial<FeedFilter>) {
    const filters = form.filters.map((filter, currentIndex) => {
      if (currentIndex !== index) return filter;

      const next = { ...filter, ...patch };
      const property = propertyByName.get(next.property);

      if (patch.property) {
        const operator = operatorsByType[property?.type ?? "rich_text"][0];
        next.operator = operator;
        next.value = normalizeFilterValue(operator, property?.type);
      }

      if (patch.operator) {
        next.value = normalizeFilterValue(patch.operator, property?.type);
      }

      return next;
    });

    updateForm("filters", filters);
  }

  function removeFilter(index: number) {
    updateForm("filters", form.filters.filter((_, currentIndex) => currentIndex !== index));
  }

  async function saveFeed() {
    if (!serverAvailable || backupMode) return;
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
      const nextFeeds = editingId
        ? feeds.map((feed) => (feed.id === editingId ? payload.feed : feed))
        : [payload.feed, ...feeds];
      setFeeds(nextFeeds);
      backupSettings(nextFeeds);
      setNotice("Calendar feed saved.");
      setEditingId(null);
      setForm(emptyForm);
      setProperties([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save feed.");
    } finally {
      setLoading(false);
    }
  }

  async function editFeed(feed: CalendarFeed) {
    if (!serverAvailable || backupMode) return;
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
      filterMode: feed.filterMode ?? "and",
      disabled: feed.disabled
    });
    await loadProperties(feed.databaseId, true);
    document.getElementById("settings")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function deleteFeed(feedId: string) {
    if (!serverAvailable || backupMode) return;
    if (!window.confirm("Delete this calendar feed?")) return;

    setLoading(true);
    setError("");
    try {
      await api(`/api/feeds/${feedId}`, { method: "DELETE" });
      const nextFeeds = feeds.filter((feed) => feed.id !== feedId);
      setFeeds(nextFeeds);
      backupSettings(nextFeeds);


      if (editingId === feedId) {
        setEditingId(null);
        setForm(emptyForm);
        setProperties([]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete feed.");
    } finally {
      setLoading(false);
    }
  }

  async function refreshFeed(feedId: string, _feedName: string) {
    if (!serverAvailable || backupMode) return;
    setRefreshingIds((current) => new Set([...current, feedId]));
    setError("");
    try {
      const payload = await api<{ ok: boolean; lastUpdated: string; eventCount: number }>(
        `/api/feeds/${feedId}/refresh`,
        { method: "POST" }
      );
      setFeeds((current) =>
        current.map((feed) =>
          feed.id === feedId
            ? { ...feed, state: "available", errorMessage: undefined, lastUpdated: payload.lastUpdated }
            : feed
        )
      );
      setLastRefreshTime(payload.lastUpdated);

      setNotice("Synced successfully.");
    } catch (e) {
      const message = e instanceof Error ? e.message : "Refresh failed.";
      setFeeds((current) =>
        current.map((feed) =>
          feed.id === feedId ? { ...feed, state: "error", errorMessage: message } : feed
        )
      );

      setError(message);
    } finally {
      await loadSyncStatus().catch(() => setStatusError("無法取得最新同步狀態。"));
      setRefreshingIds((current) => {
        const next = new Set(current);
        next.delete(feedId);
        return next;
      });
    }
  }

  async function copyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setNotice("Calendar URL copied.");
    } catch {
      const textArea = document.createElement("textarea");
      textArea.value = url;
      textArea.setAttribute("readonly", "true");
      textArea.style.position = "fixed";
      textArea.style.left = "-9999px";
      document.body.appendChild(textArea);
      textArea.select();
      if (document.execCommand("copy")) setNotice("Calendar URL copied.");
      else setError("Browser denied clipboard access.");
      document.body.removeChild(textArea);
    }
  }

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">NS</div>
          <div>
            <div>NOTION</div>
            <div className="brand-subtitle">Calendar operations</div>
          </div>
        </div>

        <div className="sidebar-section">
          <div className="sidebar-label">Modules</div>
          <a className="nav-link active" href="/">
            <span>Calendar Feed</span>
            <span>01</span>
          </a>
          <a className="nav-link" href="/email-to-notion">
            <span>Email to Notion</span>
            <span>02</span>
          </a>
        </div>

        <div className="sidebar-section">
          <div className="sidebar-label">Calendar</div>
          <a className="nav-link" href="#settings">Settings</a>
          <a className="nav-link" href="#calendars">My Calendars</a>
          <a className="nav-link" href="#activity">Activity</a>
        </div>
      </aside>

      <section className="main">
        <header className="page-header">
          <div>
            <div className="eyebrow">Calendar feed studio</div>
            <h1 className="page-title">Notion Calendar</h1>
            <p className="page-copy">
              以 Notion database 作為資料來源，建立可訂閱的 ICS feed。設定欄位、篩選條件與同步頻率後，即可提供 Google Calendar / Apple Calendar 使用。
            </p>
          </div>
          <div className="toolbar">
            <button className="btn" onClick={loadInitialData} disabled={loading}>Reload</button>
            <button className="btn btn-primary" onClick={startNewFeed} disabled={!serverAvailable || backupMode}>New Calendar Feed</button>
          </div>
        </header>

        <div className="metrics-grid">
          <div className="metric-card">
            <div className="metric-label">Databases</div>
            <div className="metric-value">{loading && databases.length === 0 ? "..." : error && databases.length === 0 ? "--" : databases.length}</div>
            <div className="metric-note">Notion 可存取資料庫</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Calendar Feeds</div>
            <div className="metric-value">{loading && feeds.length === 0 ? "..." : error && feeds.length === 0 ? "--" : feeds.length}</div>
            <div className="metric-note">{activeFeeds.length} active</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Last Sync</div>
            <div className="metric-value">{formatTime(lastRefreshTime)}</div>
            <div className="metric-note">Loaded {formatTime(pageLoadTime)}</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Now</div>
            <div className="metric-value">{formatTime(now)}</div>
            <div className="metric-note">Asia/Taipei</div>
          </div>
        </div>

        {error && <div className="alert alert-error">{error}</div>}
        {notice && <div className="alert alert-success">{notice}</div>}

        <SettingsBackupPanel backup={settingsBackup} previous={previousBackup} backupError={backupError} backupMode={backupMode} serverAvailable={serverAvailable} onRestored={loadInitialData} />

        <section id="settings" className="panel">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">{editingId ? "Edit Calendar Feed" : "General Settings"}</h2>
              <div className="panel-subtitle">選擇 Notion database，並指定行事曆 feed 的基本資訊。</div>
            </div>
            {editingId && <span className="status-badge status-available">Editing</span>}
          </div>

          <div className="panel-body">
            <div className="form-grid">
              <div className="field">
                <label className="label" htmlFor="database">Notion Database</label>
                <select id="database" className="select" value={form.databaseId} onChange={(event) => handleDatabaseChange(event.target.value)}>
                  <option value="">{loading ? "Loading..." : "Select database"}</option>
                  {databases.map((database) => (
                    <option key={database.id} value={database.id}>{database.title}</option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label className="label" htmlFor="calendar-name">Calendar Name</label>
                <input id="calendar-name" className="input" value={form.name} onChange={(event) => updateForm("name", event.target.value)} placeholder="My Calendar" />
              </div>

              <div className="field">
                <label className="label" htmlFor="refresh-rate">背景同步間隔</label>
                <select id="refresh-rate" className="select" value={form.refreshRate} onChange={(event) => updateForm("refreshRate", Number(event.target.value))}>
                  {refreshRates.map((rate) => (
                    <option key={rate.value} value={rate.value}>{rate.label}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">Property Settings</h2>
              <div className="panel-subtitle">把 Notion 欄位對應到 ICS 事件欄位。</div>
            </div>
            {propertiesLoading && <span className="status-badge status-disabled">Loading</span>}
          </div>

          <div className="panel-body">
            <div className="form-grid">
              <div className="field">
                <label className="label" htmlFor="date-property">Date property</label>
                <select id="date-property" className="select" value={form.dateProperty} onChange={(event) => updateForm("dateProperty", event.target.value)} disabled={propertiesLoading}>
                  <option value="">Select date field</option>
                  {dateProperties.map((property) => (
                    <option key={property.name} value={property.name}>{property.name}</option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label className="label" htmlFor="title-property">Title property</label>
                <select id="title-property" className="select" value={form.titleProperty} onChange={(event) => updateForm("titleProperty", event.target.value)} disabled={propertiesLoading}>
                  <option value="">Select title field</option>
                  {titleProperties.map((property) => (
                    <option key={property.name} value={property.name}>{property.name}</option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label className="label" htmlFor="location-property">Location property</label>
                <select id="location-property" className="select" value={form.locationProperty ?? ""} onChange={(event) => updateForm("locationProperty", event.target.value)} disabled={propertiesLoading}>
                  <option value="">None</option>
                  {optionalProperties.map((property) => (
                    <option key={property.name} value={property.name}>{property.name}</option>
                  ))}
                </select>
              </div>

              <div className="field full">
                <span className="label">Description properties</span>
                {form.databaseId ? (
                  <div className="check-list">
                    {optionalProperties.map((property) => (
                      <label key={property.name} className="check-item">
                        <input
                          type="checkbox"
                          checked={form.descriptionProperties.includes(property.name)}
                          onChange={(event) =>
                            updateForm(
                              "descriptionProperties",
                              event.target.checked
                                ? [...form.descriptionProperties, property.name]
                                : form.descriptionProperties.filter((name) => name !== property.name)
                            )
                          }
                        />
                        <span>{property.name}</span>
                      </label>
                    ))}
                  </div>
                ) : (
                  <div className="empty-state">Select a database first.</div>
                )}
              </div>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">Filter Settings</h2>
              <div className="panel-subtitle">建立 Notion-like filters，決定哪些頁面要出現在 feed。AND 需要全部符合，OR 只要其中一個符合。</div>
            </div>
            <button className="btn" onClick={addFilter} disabled={properties.length === 0}>Add Filter</button>
          </div>

          <div className="panel-body">
            <div className="form-grid" style={{ marginBottom: 18 }}>
              <div className="field">
                <label className="label" htmlFor="filter-mode">Filter Match Mode</label>
                <select
                  id="filter-mode"
                  className="select"
                  value={form.filterMode ?? "and"}
                  onChange={(event) => updateForm("filterMode", event.target.value as CalendarFeedInput["filterMode"])}
                >
                  <option value="and">All filters must match (AND)</option>
                  <option value="or">Any filter can match (OR)</option>
                </select>
              </div>
            </div>

            {form.filters.length > 0 ? (
              <div className="filter-list">
                {form.filters.map((filter, index) => {
                  const property = propertyByName.get(filter.property);
                  const operators = operatorsByType[property?.type ?? "rich_text"] ?? [];
                  const needsValue = filter.operator !== "is_empty" && filter.operator !== "is_not_empty";

                  return (
                    <div key={`${filter.property}-${index}`} className="filter-row">
                      <select className="select" value={filter.property} onChange={(event) => updateFilter(index, { property: event.target.value })}>
                        {properties.map((item) => (
                          <option key={item.name} value={item.name}>{item.name}</option>
                        ))}
                      </select>

                      <select className="select" value={filter.operator} onChange={(event) => updateFilter(index, { operator: event.target.value as FilterOperator })}>
                        {operators.map((operator) => (
                          <option key={operator} value={operator}>{labelize(operator)}</option>
                        ))}
                      </select>

                      {needsValue ? (
                        property?.type === "checkbox" ? (
                          <select className="select" value={String(filter.value)} onChange={(event) => updateFilter(index, { value: event.target.value === "true" })}>
                            <option value="true">true</option>
                            <option value="false">false</option>
                          </select>
                        ) : property?.type === "date" ? (
                          <input className="input" type="date" value={String(filter.value)} onChange={(event) => updateFilter(index, { value: event.target.value })} />
                        ) : property?.options?.length ? (
                          <select className="select" value={String(filter.value)} onChange={(event) => updateFilter(index, { value: event.target.value })}>
                            <option value="">Select value</option>
                            {property.options.map((option) => (
                              <option key={option} value={option}>{option}</option>
                            ))}
                          </select>
                        ) : (
                          <input className="input" placeholder="Value" value={String(filter.value)} onChange={(event) => updateFilter(index, { value: event.target.value })} />
                        )
                      ) : (
                        <div className="hint">No value required</div>
                      )}

                      <button className="btn btn-danger" onClick={() => removeFilter(index)}>Remove</button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="empty-state">No filters. All database pages with a valid date field will be included.</div>
            )}
          </div>
        </section>

        <section className="panel">
          <div className="panel-body">
            <div className="toolbar" style={{ justifyContent: "space-between" }}>
              <label className="switch-row">
                <input type="checkbox" checked={Boolean(form.disabled)} onChange={(event) => updateForm("disabled", event.target.checked)} />
                Disable this feed
              </label>
              <div className="toolbar">
                {editingId && <button className="btn" onClick={() => { setEditingId(null); setForm(emptyForm); setProperties([]); }}>Cancel</button>}
                <button className="btn btn-primary" onClick={saveFeed} disabled={loading || propertiesLoading || !serverAvailable || backupMode}>
                  {loading ? "Saving" : "Save Calendar Feed"}
                </button>
              </div>
            </div>
          </div>
        </section>

        <section id="calendars" className="panel">
          <div className="panel-body" hidden={backupMode}>
            <div className="hint">背景排程最近完成：{formatTime(scheduler?.lastFinishedAt)}</div>
            {(!scheduler?.lastFinishedAt || (now && Date.parse(now) - Date.parse(scheduler.lastFinishedAt) > 7 * 60000)) && <div className="alert alert-warning">{scheduler?.lastStartedAt ? "背景排程更新延遲，正在執行或需要檢查排程服務。" : "背景排程尚未完成首次執行，請確認排程服務已啟用。"}</div>}
            {scheduler?.errorMessage && <div className="alert alert-warning">{scheduler.errorMessage}</div>}
            {statusError && <div className="alert alert-warning">{statusError}</div>}
          </div>
          <div className="panel-header">
            <div>
              <h2 className="panel-title">My Calendars</h2>
              <div className="panel-subtitle">伺服器每 5 分鐘檢查更新；此畫面每分鐘讀取狀態，背景分頁暫停查詢。手機依訂閱設定更新。</div>
            </div>
          </div>

          <div className="panel-body">
            {feeds.length > 0 ? (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>State</th>
                      <th>Notion Database</th>
                      <th>Calendar URL</th>
                      <th>最後成功 / 下次預計</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {feeds.map((feed) => {
                      const database = databases.find((item) => item.id === feed.databaseId);
                      const isRefreshing = refreshingIds.has(feed.id);
                      const delayed = !feed.disabled && (!feed.lastUpdated || Date.parse(now) > Date.parse(feed.lastUpdated) + feed.refreshRate * 1000 + 60000);

                      return (
                        <tr key={feed.id}>
                          <td>
                            <strong>{feed.name}</strong>
                            <FeedSettingsDetails feed={feed} />
                            {feed.errorMessage && <div className="hint">{feed.errorMessage}</div>}
                          </td>
                          <td>
                            <span className={`status-badge ${delayed && feed.state !== "error" ? "status-error" : stateClass(feed.state)}`}>{backupMode ? "設定備份" : feed.disabled ? "Disabled" : !feed.lastUpdated ? "等待首次同步" : feed.state === "error" ? "同步失敗" : delayed ? "更新延遲" : "已同步"}</span>
                          </td>
                          <td>{database?.title ?? feed.databaseId}</td>
                          <td>
                            <div className="url-row">
                              <input className="input mono truncate" readOnly value={feed.calendarUrl} />
                              <button className="btn" onClick={() => copyUrl(feed.calendarUrl)}>Copy</button>
                            </div>
                            {isLocalUrl(feed.calendarUrl) && (
                              <div className="alert alert-warning" style={{ margin: "8px 0 0" }}>
                                Google / Apple Calendar cannot fetch localhost URLs.
                              </div>
                            )}
                          </td>
                          <td><div>{feed.lastUpdated ? formatTime(feed.lastUpdated) : "尚未成功"}</div>{!feed.disabled && <div className="hint">下次：{feed.nextSyncAt ? formatTime(feed.nextSyncAt) : "等待排程"}</div>}{feed.lastAttemptAt && <div className="hint">最近嘗試：{formatTime(feed.lastAttemptAt)}</div>}</td>
                          <td>
                            <div className="toolbar">
                              <button className="btn" onClick={() => refreshFeed(feed.id, feed.name)} disabled={isRefreshing || !serverAvailable || backupMode}>
                                <span className={isRefreshing ? "spin" : ""}>R</span>
                                {isRefreshing ? "Syncing" : "Sync"}
                              </button>
                              <button className="btn" onClick={() => editFeed(feed)} disabled={!serverAvailable || backupMode}>Edit</button>
                              <button className="btn btn-danger" onClick={() => deleteFeed(feed.id)} disabled={!serverAvailable || backupMode}>Delete</button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="empty-state">{error ? "暫時無法讀取行事曆，請先處理上方錯誤；這不代表資料已被刪除。" : "No calendar feeds yet."}</div>
            )}
          </div>
        </section>

        <section id="activity" className="panel">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">Activity</h2>
              <div className="panel-subtitle">最近 30 筆記錄。無變更的背景檢查每小時記錄一次；變更、失敗與恢復立即記錄。</div>
            </div>
            <button className="btn" onClick={() => void loadActivity()} disabled={backupMode}>更新記錄</button>
          </div>

          <div className="panel-body">
            {activityError && <div className="alert alert-error">{activityError}</div>}
            {syncLogs.length > 0 ? (
              <div className="filter-list">
                {syncLogs.map((log) => (
                  <div key={log.id} className="activity-row">
                    <div className="mono">{formatTime(log.time)}</div>
                    <div>{log.feedName}<div className="hint">{log.source === "scheduled" ? "背景排程" : log.source === "manual" ? "手動同步" : "首次訂閱"}</div></div>
                    <span className={`status-badge ${log.status === "success" ? "status-available" : "status-error"}`}>
                      {log.status === "success" ? "Synced" : "Error"}
                    </span>
                    <div>{log.eventCount !== undefined ? `${log.eventCount} events` : "--"}</div>
                    <div className="truncate">{log.message ?? ""}</div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty-state">{activityLoaded ? "No sync activity yet." : "顯示此區域時載入同步記錄。"}</div>
            )}
          </div>
        </section>
      </section>
    </main>
  );
}
