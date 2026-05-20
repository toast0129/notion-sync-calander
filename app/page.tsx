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

type SyncLog = {
  id: string;
  feedName: string;
  time: string;
  status: "success" | "error";
  eventCount?: number;
  message?: string;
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
  if (operator === "is_empty" || operator === "is_not_empty") return "";
  if (type === "checkbox") return true;
  return "";
}

function stateLabel(state: CalendarFeed["state"]) {
  if (state === "available") return "Available";
  if (state === "disabled") return "Disabled";
  return "Error";
}

function stateDotColor(state: CalendarFeed["state"]) {
  if (state === "available") return "#22c55e";
  if (state === "disabled") return "#94a3b8";
  return "#ef4444";
}

function isLocalUrl(url: string) {
  return url.includes("localhost") || url.includes("127.0.0.1") || url.includes("[::1]");
}

function formatTime(iso: string) {
  return new Date(iso).toLocaleString("zh-TW", {
    month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit"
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
  const [pageLoadTime] = useState(() => new Date().toISOString());
  const [lastRefreshTime, setLastRefreshTime] = useState<string | null>(null);
  const [syncLogs, setSyncLogs] = useState<SyncLog[]>([]);
  const [now, setNow] = useState(() => new Date().toISOString());

  // 記錄每個 feed 的 timer
  const autoRefreshTimers = useRef<Map<string, ReturnType<typeof setInterval>>>(new Map());

  // 每秒更新時鐘
  useEffect(() => {
    const t = setInterval(() => setNow(new Date().toISOString()), 1000);
    return () => clearInterval(t);
  }, []);

  const propertyByName = useMemo(
    () => new Map(properties.map((p) => [p.name, p])),
    [properties]
  );

  function addSyncLog(feedName: string, status: "success" | "error", eventCount?: number, message?: string) {
    setSyncLogs((prev) => [{
      id: Math.random().toString(36).slice(2),
      feedName, time: new Date().toISOString(), status, eventCount, message
    }, ...prev].slice(0, 30));
  }

  async function api<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "Request failed.");
    return payload as T;
  }

  // 自動刷新：每個 feed 依照自己的 refreshRate 設定 interval
  function setupAutoRefresh(feedList: CalendarFeed[]) {
    // 清除舊的 timers
    autoRefreshTimers.current.forEach((t) => clearInterval(t));
    autoRefreshTimers.current.clear();

    feedList.forEach((feed) => {
      if (feed.disabled) return;
      const ms = feed.refreshRate * 1000;
      const timer = setInterval(async () => {
        try {
          const payload = await api<{ ok: boolean; lastUpdated: string; eventCount: number }>(
            `/api/feeds/${feed.id}/refresh`, { method: "POST" }
          );
          setFeeds((c) => c.map((f) => f.id === feed.id ? { ...f, state: "available", lastUpdated: payload.lastUpdated } : f));
          setLastRefreshTime(payload.lastUpdated);
          addSyncLog(feed.name, "success", payload.eventCount);
        } catch (e) {
          addSyncLog(feed.name, "error", undefined, e instanceof Error ? e.message : "Auto refresh failed.");
        }
      }, ms);
      autoRefreshTimers.current.set(feed.id, timer);
    });
  }

  // 清除 timers on unmount
  useEffect(() => {
    return () => {
      autoRefreshTimers.current.forEach((t) => clearInterval(t));
    };
  }, []);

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
      setLastRefreshTime(new Date().toISOString());
      setupAutoRefresh(feedPayload.feeds);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load data.");
    } finally {
      setLoading(false);
    }
  }

  async function loadProperties(databaseId: string, keepMapping = false) {
    if (!databaseId) { setProperties([]); return; }
    setPropertiesLoading(true);
    setError("");
    try {
      const payload = await api<{ properties: PropertySummary[] }>(
        `/api/notion/databases/${encodeURIComponent(databaseId)}/properties`
      );
      setProperties(payload.properties);
      if (!keepMapping) {
        const date = payload.properties.find((p) => p.type === "date")?.name ?? "";
        const title = payload.properties.find((p) => p.type === "title")?.name ?? "";
        setForm((c) => ({ ...c, dateProperty: date, titleProperty: title, locationProperty: "", descriptionProperties: [], filters: [] }));
      }
    } catch (e) {
      setProperties([]);
      setError(e instanceof Error ? e.message : "Failed to load properties.");
    } finally {
      setPropertiesLoading(false);
    }
  }

  useEffect(() => { loadInitialData(); }, []);

  function updateForm<K extends keyof CalendarFeedInput>(key: K, value: CalendarFeedInput[K]) {
    setForm((c) => ({ ...c, [key]: value }));
  }

  function handleDatabaseChange(databaseId: string) {
    const database = databases.find((item) => item.id === databaseId);
    setForm((c) => ({ ...c, databaseId, name: c.name || database?.title || "" }));
    loadProperties(databaseId);
  }

  function addFilter() {
    const first = properties[0];
    if (!first) return;
    const operator = operatorsByType[first.type][0];
    updateForm("filters", [...form.filters, { property: first.name, operator, value: normalizeFilterValue(operator, first.type) }]);
  }

  function updateFilter(index: number, patch: Partial<FeedFilter>) {
    const filters = form.filters.map((filter, i) => {
      if (i !== index) return filter;
      const next = { ...filter, ...patch };
      const property = propertyByName.get(next.property);
      if (patch.property) {
        const operator = operatorsByType[property?.type ?? "rich_text"][0];
        next.operator = operator;
        next.value = normalizeFilterValue(operator, property?.type);
      }
      if (patch.operator) next.value = normalizeFilterValue(patch.operator, property?.type);
      return next;
    });
    updateForm("filters", filters);
  }

  function removeFilter(index: number) {
    updateForm("filters", form.filters.filter((_, i) => i !== index));
  }

  async function saveFeed() {
    setLoading(true); setError(""); setNotice("");
    try {
      const payload = await api<{ feed: CalendarFeed }>(
        editingId ? `/api/feeds/${editingId}` : "/api/feeds",
        { method: editingId ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form) }
      );
      const newFeeds = editingId
        ? feeds.map((f) => (f.id === editingId ? payload.feed : f))
        : [payload.feed, ...feeds];
      setFeeds(newFeeds);
      setupAutoRefresh(newFeeds);
      setNotice("Calendar feed saved.");
      setEditingId(null); setForm(emptyForm); setProperties([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save feed.");
    } finally {
      setLoading(false);
    }
  }

  async function editFeed(feed: CalendarFeed) {
    setEditingId(feed.id);
    setForm({ name: feed.name, databaseId: feed.databaseId, refreshRate: feed.refreshRate, dateProperty: feed.dateProperty, titleProperty: feed.titleProperty, locationProperty: feed.locationProperty ?? "", descriptionProperties: feed.descriptionProperties, filters: feed.filters, disabled: feed.disabled });
    await loadProperties(feed.databaseId, true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function deleteFeed(feedId: string) {
    if (!window.confirm("Delete this calendar feed?")) return;
    setLoading(true); setError("");
    try {
      await api(`/api/feeds/${feedId}`, { method: "DELETE" });
      const newFeeds = feeds.filter((f) => f.id !== feedId);
      setFeeds(newFeeds);
      setupAutoRefresh(newFeeds);
      // 清除該 feed 的 timer
      const t = autoRefreshTimers.current.get(feedId);
      if (t) { clearInterval(t); autoRefreshTimers.current.delete(feedId); }
      if (editingId === feedId) { setEditingId(null); setForm(emptyForm); setProperties([]); }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete feed.");
    } finally {
      setLoading(false);
    }
  }

  async function refreshFeed(feedId: string, feedName: string) {
    setRefreshingIds((prev) => new Set([...prev, feedId]));
    setError("");
    try {
      const payload = await api<{ ok: boolean; lastUpdated: string; eventCount: number }>(
        `/api/feeds/${feedId}/refresh`, { method: "POST" }
      );
      setFeeds((c) => c.map((f) => f.id === feedId ? { ...f, state: "available", lastUpdated: payload.lastUpdated } : f));
      setLastRefreshTime(payload.lastUpdated);
      addSyncLog(feedName, "success", payload.eventCount);
      setNotice("Synced successfully.");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Refresh failed.";
      addSyncLog(feedName, "error", undefined, msg);
      setError(msg);
    } finally {
      setRefreshingIds((prev) => { const s = new Set(prev); s.delete(feedId); return s; });
    }
  }

  async function copyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setNotice("Calendar URL copied.");
    } catch {
      const ta = document.createElement("textarea");
      ta.value = url; ta.setAttribute("readonly", "true"); ta.style.position = "fixed"; ta.style.left = "-9999px";
      document.body.appendChild(ta); ta.select();
      if (document.execCommand("copy")) setNotice("Calendar URL copied.");
      else setError("Browser denied clipboard access.");
      document.body.removeChild(ta);
    }
  }

  const dateProperties = properties.filter((p) => p.type === "date");
  const titleProperties = properties.filter((p) => p.type === "title");
  const optionalProperties = properties.filter((p) => p.type !== "date");

  return (
    <>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Manrope:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap');
        *, *::before, *::after { box-sizing: border-box; }
        body { margin: 0; background: #f4f2ee; }
        select, input, button { font-family: inherit; }
        @keyframes spin { to { transform: rotate(360deg); } }
        @keyframes fadeSlideIn { from { opacity:0; transform:translateY(-8px); } to { opacity:1; transform:translateY(0); } }
        @keyframes pulse { 0%,100% { opacity:1; } 50% { opacity:0.4; } }
      `}</style>

      <main style={{ background: "#f4f2ee", minHeight: "100vh", fontFamily: "Manrope, sans-serif", color: "#1a1a1a" }}>

        {/* Top status bar */}
        <div style={{ background: "#1a1a1a", color: "#f4f2ee", padding: "8px 36px", display: "flex", alignItems: "center", justifyContent: "space-between", fontFamily: "'JetBrains Mono', monospace", fontSize: 11, letterSpacing: "0.08em", flexWrap: "wrap", gap: 8 }}>
          <span style={{ textTransform: "uppercase", opacity: 0.5 }}>Notion × Calendar Feed</span>
          <div style={{ display: "flex", alignItems: "center", gap: 20, flexWrap: "wrap" }}>
            <span style={{ opacity: 0.5 }}>Loaded · {formatTime(pageLoadTime)}</span>
            <span style={{ opacity: 0.7 }}>Now · {formatTime(now)}</span>
            {lastRefreshTime && (
              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#22c55e", display: "inline-block", boxShadow: "0 0 6px #22c55e", animation: "pulse 2s infinite" }} />
                Last synced · {formatTime(lastRefreshTime)}
              </span>
            )}
          </div>
        </div>

        {/* Nav */}
        <nav style={{ maxWidth: 1280, margin: "0 auto", padding: "20px 36px", display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: "1px solid #d8d5cd", flexWrap: "wrap", gap: 12 }}>
          <div style={{ fontFamily: "'Instrument Serif', serif", fontSize: 22, fontStyle: "italic" }}>notion · cal</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <a href="#settings" style={{ padding: "8px 18px", borderRadius: 999, border: "1px solid #d8d5cd", background: "#fff", fontSize: 13, fontWeight: 500, textDecoration: "none", color: "#1a1a1a" }}>Settings</a>
            <a href="#calendars" style={{ padding: "8px 18px", borderRadius: 999, border: "1px solid #d8d5cd", background: "#fff", fontSize: 13, fontWeight: 500, textDecoration: "none", color: "#1a1a1a" }}>My Calendars</a>
            <a href="#activity" style={{ padding: "8px 18px", borderRadius: 999, border: "1px solid #d8d5cd", background: "#fff", fontSize: 13, fontWeight: 500, textDecoration: "none", color: "#1a1a1a" }}>
              Activity
              {syncLogs.length > 0 && (
                <span style={{ marginLeft: 6, background: "#1a1a1a", color: "#f4f2ee", borderRadius: 999, padding: "1px 7px", fontSize: 10 }}>{syncLogs.length}</span>
              )}
            </a>
          </div>
        </nav>

        <div style={{ maxWidth: 1280, margin: "0 auto", padding: "48px 36px 80px" }}>

          {/* Hero */}
          <header style={{ marginBottom: 48 }}>
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "#8a8a86", marginBottom: 12 }}>Notion × Calendar · 當月事件自動同步</div>
            <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 24, flexWrap: "wrap" }}>
              <h1 style={{ fontFamily: "'Instrument Serif', serif", fontSize: "clamp(48px, 8vw, 96px)", lineHeight: 0.9, letterSpacing: "-0.02em", margin: 0, fontWeight: 400 }}>
                calendar.<br />feed.
              </h1>
              <button onClick={() => { setEditingId(null); setForm(emptyForm); setProperties([]); setNotice(""); setError(""); }} disabled={loading}
                style={{ display: "inline-flex", alignItems: "center", gap: 10, background: "#fff", border: "1px solid #d8d5cd", borderRadius: 999, padding: "10px 10px 10px 22px", fontSize: 13, fontWeight: 500, cursor: "pointer" }}>
                New Calendar Feed
                <span style={{ width: 32, height: 32, background: "#1a1a1a", color: "#f4f2ee", borderRadius: "50%", display: "grid", placeItems: "center", fontSize: 18 }}>+</span>
              </button>
            </div>
            <p style={{ marginTop: 20, maxWidth: 560, fontSize: 14, color: "#4a4a48", lineHeight: 1.6 }}>
              選擇 Notion 資料庫，設定欄位對應，訂閱 iCal URL 到 Google / Apple Calendar。每個行事曆依設定自動同步當月資料。
            </p>
          </header>

          {/* Alerts */}
          {error && <div style={{ marginBottom: 20, padding: "14px 18px", borderRadius: 14, border: "1px solid #f5c2c2", background: "#fff5f5", fontSize: 13, color: "#c0392b" }}>{error}</div>}
          {notice && <div style={{ marginBottom: 20, padding: "14px 18px", borderRadius: 14, border: "1px solid #b7e4c7", background: "#f0faf4", fontSize: 13, color: "#1a7a40" }}>{notice}</div>}

          {/* Settings */}
          <section id="settings" style={{ background: "#fff", borderRadius: 28, border: "1px solid #e5e2dc", padding: "36px 40px", marginBottom: 24 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 32 }}>
              <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "#8a8a86" }}>01</div>
              <div style={{ flex: 1, height: 1, background: "#e5e2dc" }} />
              <h2 style={{ margin: 0, fontFamily: "'Instrument Serif', serif", fontSize: 28, fontWeight: 400 }}>{editingId ? "Edit Feed" : "General Settings"}</h2>
            </div>
            <div style={{ display: "grid", gap: 24 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 16 }}>
                {[
                  { label: "Notion Database", content: <select value={form.databaseId} onChange={(e) => handleDatabaseChange(e.target.value)} style={{ width: "100%", borderRadius: 12, border: "1px solid #d8d5cd", background: "#f4f2ee", padding: "12px 16px", fontSize: 15, outline: "none" }}><option value="">{loading ? "Loading..." : "Select database"}</option>{databases.map((db) => <option key={db.id} value={db.id}>{db.title}</option>)}</select> },
                  { label: "Calendar Name", content: <input value={form.name} onChange={(e) => updateForm("name", e.target.value)} placeholder="My Calendar" style={{ width: "100%", borderRadius: 12, border: "1px solid #d8d5cd", background: "#f4f2ee", padding: "12px 16px", fontSize: 15, outline: "none" }} /> },
                  { label: "Auto Sync Rate", content: <select value={form.refreshRate} onChange={(e) => updateForm("refreshRate", Number(e.target.value))} style={{ width: "100%", borderRadius: 12, border: "1px solid #d8d5cd", background: "#f4f2ee", padding: "12px 16px", fontSize: 15, outline: "none" }}>{refreshRates.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select> }
                ].map(({ label, content }) => (
                  <div key={label}>
                    <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10, letterSpacing: "0.1em", textTransform: "uppercase", color: "#8a8a86", marginBottom: 8 }}>{label}</div>
                    {content}
                  </div>
                ))}
              </div>
              <div style={{ height: 1, background: "#e5e2dc" }} />
              <div>
                <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10, letterSpacing: "0.1em", textTransform: "uppercase", color: "#8a8a86", marginBottom: 16 }}>Property Settings</div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 16 }}>
                  {[
                    { label: "Date property *", el: <select value={form.dateProperty} onChange={(e) => updateForm("dateProperty", e.target.value)} disabled={propertiesLoading} style={{ width: "100%", borderRadius: 12, border: "1px solid #d8d5cd", background: "#f4f2ee", padding: "12px 16px", fontSize: 15, outline: "none" }}><option value="">Select date field</option>{dateProperties.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}</select> },
                    { label: "Title property *", el: <select value={form.titleProperty} onChange={(e) => updateForm("titleProperty", e.target.value)} disabled={propertiesLoading} style={{ width: "100%", borderRadius: 12, border: "1px solid #d8d5cd", background: "#f4f2ee", padding: "12px 16px", fontSize: 15, outline: "none" }}><option value="">Select title field</option>{titleProperties.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}</select> },
                    { label: "Location property", el: <select value={form.locationProperty ?? ""} onChange={(e) => updateForm("locationProperty", e.target.value)} disabled={propertiesLoading} style={{ width: "100%", borderRadius: 12, border: "1px solid #d8d5cd", background: "#f4f2ee", padding: "12px 16px", fontSize: 15, outline: "none" }}><option value="">None</option>{optionalProperties.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}</select> },
                  ].map(({ label, el }) => (
                    <div key={label}>
                      <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10, letterSpacing: "0.1em", textTransform: "uppercase", color: "#8a8a86", marginBottom: 8 }}>{label}</div>
                      {el}
                    </div>
                  ))}
                  <div>
                    <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10, letterSpacing: "0.1em", textTransform: "uppercase", color: "#8a8a86", marginBottom: 8 }}>Description properties</div>
                    {form.databaseId ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        {optionalProperties.map((p) => (
                          <label key={p.name} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer" }}>
                            <input type="checkbox" checked={form.descriptionProperties.includes(p.name)}
                              onChange={(e) => updateForm("descriptionProperties", e.target.checked ? [...form.descriptionProperties, p.name] : form.descriptionProperties.filter((n) => n !== p.name))} />
                            {p.name}
                          </label>
                        ))}
                      </div>
                    ) : <div style={{ fontSize: 13, color: "#8a8a86" }}>Select a database first.</div>}
                  </div>
                </div>
              </div>
              <div style={{ height: 1, background: "#e5e2dc" }} />
              <div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
                  <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10, letterSpacing: "0.1em", textTransform: "uppercase", color: "#8a8a86" }}>Filter Settings</div>
                  {properties.length > 0 && <button onClick={addFilter} style={{ padding: "6px 16px", borderRadius: 999, border: "1px solid #d8d5cd", background: "#fff", fontSize: 12, fontWeight: 500, cursor: "pointer" }}>+ Add filter</button>}
                </div>
                {form.filters.length > 0 ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    {form.filters.map((filter, index) => {
                      const property = propertyByName.get(filter.property);
                      const operators = operatorsByType[property?.type ?? "rich_text"] ?? [];
                      const needsValue = filter.operator !== "is_empty" && filter.operator !== "is_not_empty";
                      return (
                        <div key={index} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", padding: "14px 16px", borderRadius: 14, background: "#f4f2ee", border: "1px solid #e5e2dc" }}>
                          <select value={filter.property} onChange={(e) => updateFilter(index, { property: e.target.value })} style={{ borderRadius: 10, border: "1px solid #d8d5cd", background: "#fff", padding: "8px 12px", fontSize: 13, outline: "none" }}>{properties.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}</select>
                          <select value={filter.operator} onChange={(e) => updateFilter(index, { operator: e.target.value as FilterOperator })} style={{ borderRadius: 10, border: "1px solid #d8d5cd", background: "#fff", padding: "8px 12px", fontSize: 13, outline: "none" }}>{operators.map((op) => <option key={op} value={op}>{labelize(op)}</option>)}</select>
                          {needsValue && (
                            property?.type === "checkbox" ? (
                              <select value={String(filter.value)} onChange={(e) => updateFilter(index, { value: e.target.value === "true" })} style={{ borderRadius: 10, border: "1px solid #d8d5cd", background: "#fff", padding: "8px 12px", fontSize: 13, outline: "none" }}><option value="true">true</option><option value="false">false</option></select>
                            ) : property?.type === "date" ? (
                              <input type="date" value={String(filter.value)} onChange={(e) => updateFilter(index, { value: e.target.value })} style={{ borderRadius: 10, border: "1px solid #d8d5cd", background: "#fff", padding: "8px 12px", fontSize: 13, outline: "none" }} />
                            ) : property?.options?.length ? (
                              <select value={String(filter.value)} onChange={(e) => updateFilter(index, { value: e.target.value })} style={{ borderRadius: 10, border: "1px solid #d8d5cd", background: "#fff", padding: "8px 12px", fontSize: 13, outline: "none" }}><option value="">Select value</option>{property.options.map((opt) => <option key={opt} value={opt}>{opt}</option>)}</select>
                            ) : (
                              <input placeholder="Value" value={String(filter.value)} onChange={(e) => updateFilter(index, { value: e.target.value })} style={{ borderRadius: 10, border: "1px solid #d8d5cd", background: "#fff", padding: "8px 12px", fontSize: 13, outline: "none" }} />
                            )
                          )}
                          <button onClick={() => removeFilter(index)} style={{ padding: "8px 14px", borderRadius: 10, border: "1px solid #f5c2c2", background: "#fff5f5", fontSize: 12, color: "#c0392b", cursor: "pointer" }}>Remove</button>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div style={{ padding: "20px 0", fontSize: 13, color: "#8a8a86", borderTop: "1px dashed #d8d5cd" }}>No filters. Use this for all events, or add filters like person contains Toast, category equals all hands, or status does not equal canceled.</div>
                )}
              </div>
              <div style={{ height: 1, background: "#e5e2dc" }} />
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer", color: "#4a4a48" }}>
                  <input type="checkbox" checked={Boolean(form.disabled)} onChange={(e) => updateForm("disabled", e.target.checked)} />
                  Disable this feed
                </label>
                <div style={{ display: "flex", gap: 10 }}>
                  {editingId && <button onClick={() => { setEditingId(null); setForm(emptyForm); setProperties([]); }} style={{ padding: "12px 24px", borderRadius: 999, border: "1px solid #d8d5cd", background: "#fff", fontSize: 13, fontWeight: 500, cursor: "pointer" }}>Cancel</button>}
                  <button onClick={saveFeed} disabled={loading || propertiesLoading}
                    style={{ display: "inline-flex", alignItems: "center", gap: 10, background: "#fff", border: "1px solid #d8d5cd", borderRadius: 999, padding: "10px 10px 10px 22px", fontSize: 13, fontWeight: 500, cursor: loading ? "not-allowed" : "pointer", opacity: loading ? 0.5 : 1 }}>
                    {loading ? "Saving…" : "Save"}
                    <span style={{ width: 32, height: 32, background: "#1a1a1a", color: "#f4f2ee", borderRadius: "50%", display: "grid", placeItems: "center", fontSize: 16 }}>→</span>
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* My Calendars */}
          <section id="calendars" style={{ background: "#fff", borderRadius: 28, border: "1px solid #e5e2dc", padding: "36px 40px", marginBottom: 24 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 32 }}>
              <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "#8a8a86" }}>02</div>
              <div style={{ flex: 1, height: 1, background: "#e5e2dc" }} />
              <h2 style={{ margin: 0, fontFamily: "'Instrument Serif', serif", fontSize: 28, fontWeight: 400 }}>My Calendars</h2>
            </div>
            {feeds.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {feeds.map((feed) => {
                  const database = databases.find((db) => db.id === feed.databaseId);
                  const isRefreshing = refreshingIds.has(feed.id);
                  const lastLog = syncLogs.find((l) => l.feedName === feed.name && l.status === "success");
                  return (
                    <div key={feed.id} style={{ borderRadius: 18, border: "1px solid #e5e2dc", background: "#f4f2ee", padding: "24px 28px" }}>
                      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                        <div>
                          <div style={{ fontFamily: "'Instrument Serif', serif", fontSize: 22, fontWeight: 400, marginBottom: 6 }}>{feed.name}</div>
                          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontFamily: "'JetBrains Mono', monospace", fontSize: 11, letterSpacing: "0.08em", textTransform: "uppercase", color: "#4a4a48" }}>
                              <span style={{ width: 6, height: 6, borderRadius: "50%", background: stateDotColor(feed.state), display: "inline-block" }} />
                              {stateLabel(feed.state)}
                            </span>
                            <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "#8a8a86" }}>{database?.title ?? feed.databaseId}</span>
                            <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "#8a8a86" }}>Auto sync · {refreshRates.find(r => r.value === feed.refreshRate)?.label ?? `${feed.refreshRate}s`}</span>
                          </div>
                          <div style={{ marginTop: 6, fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "#8a8a86" }}>
                            Last synced · {feed.lastUpdated ? formatTime(feed.lastUpdated) : "Never"}
                            {lastLog?.eventCount !== undefined && (
                              <span style={{ marginLeft: 12, background: "#1a1a1a", color: "#f4f2ee", borderRadius: 999, padding: "1px 8px", fontSize: 10 }}>
                                {lastLog.eventCount} events
                              </span>
                            )}
                          </div>
                          {feed.errorMessage && <div style={{ marginTop: 6, fontSize: 12, color: "#c0392b" }}>{feed.errorMessage}</div>}
                        </div>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          <button onClick={() => refreshFeed(feed.id, feed.name)} disabled={isRefreshing}
                            style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "8px 18px", borderRadius: 999, border: "1px solid #d8d5cd", background: "#fff", fontSize: 12, fontWeight: 500, cursor: isRefreshing ? "not-allowed" : "pointer", opacity: isRefreshing ? 0.5 : 1 }}>
                            <span style={{ display: "inline-block", animation: isRefreshing ? "spin 1s linear infinite" : "none" }}>↻</span>
                            {isRefreshing ? "Syncing…" : "Sync Now"}
                          </button>
                          <button onClick={() => editFeed(feed)} style={{ padding: "8px 18px", borderRadius: 999, border: "1px solid #d8d5cd", background: "#fff", fontSize: 12, fontWeight: 500, cursor: "pointer" }}>Edit</button>
                          <button onClick={() => deleteFeed(feed.id)} style={{ padding: "8px 18px", borderRadius: 999, border: "1px solid #f5c2c2", background: "#fff5f5", fontSize: 12, fontWeight: 500, color: "#c0392b", cursor: "pointer" }}>Delete</button>
                        </div>
                      </div>
                      <div style={{ marginTop: 16, display: "flex", gap: 8, alignItems: "center" }}>
                        <input readOnly value={feed.calendarUrl}
                          style={{ flex: 1, borderRadius: 10, border: "1px solid #d8d5cd", background: "#fff", padding: "10px 14px", fontSize: 12, fontFamily: "'JetBrains Mono', monospace", color: "#4a4a48", outline: "none", minWidth: 0 }} />
                        <button onClick={() => copyUrl(feed.calendarUrl)} style={{ padding: "10px 18px", borderRadius: 10, border: "1px solid #d8d5cd", background: "#fff", fontSize: 12, fontWeight: 500, cursor: "pointer", whiteSpace: "nowrap" }}>Copy</button>
                      </div>
                      {isLocalUrl(feed.calendarUrl) && (
                        <div style={{ marginTop: 10, padding: "10px 14px", borderRadius: 10, border: "1px solid #fde68a", background: "#fffbeb", fontSize: 12, color: "#92400e" }}>
                          Google / Apple Calendar cannot fetch localhost URLs. Set NEXT_PUBLIC_BASE_URL to a public HTTPS URL.
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ padding: "48px 0", textAlign: "center" }}>
                <div style={{ fontFamily: "'Instrument Serif', serif", fontSize: 28, color: "#b8b6b0", marginBottom: 8 }}>no calendars yet.</div>
                <div style={{ fontSize: 13, color: "#8a8a86" }}>Create your first calendar feed above.</div>
              </div>
            )}
          </section>

          {/* Activity Log */}
          <section id="activity" style={{ background: "#fff", borderRadius: 28, border: "1px solid #e5e2dc", padding: "36px 40px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 32 }}>
              <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "#8a8a86" }}>03</div>
              <div style={{ flex: 1, height: 1, background: "#e5e2dc" }} />
              <h2 style={{ margin: 0, fontFamily: "'Instrument Serif', serif", fontSize: 28, fontWeight: 400 }}>Activity</h2>
            </div>

            {syncLogs.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column" }}>
                {syncLogs.map((log, i) => (
                  <div key={log.id} style={{ display: "flex", alignItems: "center", gap: 16, padding: "14px 0", borderTop: i > 0 ? "1px solid #e5e2dc" : "none", animation: i === 0 ? "fadeSlideIn 0.3s ease" : "none", flexWrap: "wrap" }}>
                    <span style={{ width: 8, height: 8, borderRadius: "50%", background: log.status === "success" ? "#22c55e" : "#ef4444", flexShrink: 0 }} />
                    <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "#8a8a86", whiteSpace: "nowrap", minWidth: 130 }}>{formatTime(log.time)}</span>
                    <span style={{ fontFamily: "'Instrument Serif', serif", fontSize: 18, flex: 1, minWidth: 120 }}>{log.feedName}</span>
                    {log.eventCount !== undefined && (
                      <span style={{ background: "#f4f2ee", border: "1px solid #e5e2dc", borderRadius: 999, padding: "3px 12px", fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "#4a4a48", whiteSpace: "nowrap" }}>
                        {log.eventCount} events
                      </span>
                    )}
                    <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, letterSpacing: "0.08em", textTransform: "uppercase", color: log.status === "success" ? "#22c55e" : "#ef4444", whiteSpace: "nowrap" }}>
                      {log.status === "success" ? "Synced ✓" : "Error ✕"}
                    </span>
                    {log.message && <span style={{ fontSize: 12, color: "#c0392b", maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{log.message}</span>}
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ padding: "32px 0", textAlign: "center" }}>
                <div style={{ fontFamily: "'Instrument Serif', serif", fontSize: 24, color: "#b8b6b0", marginBottom: 8 }}>no activity yet.</div>
                <div style={{ fontSize: 13, color: "#8a8a86" }}>Sync 記錄會在手動或自動同步後出現在這裡。</div>
              </div>
            )}
          </section>

        </div>
      </main>
    </>
  );
}
