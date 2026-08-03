"use client";

import { useEffect, useMemo, useState } from "react";
import type {
  DatabaseSummary,
  EmailToNotionConfig,
  EmailToNotionField,
  EmailToNotionMapping,
  EmailToNotionMessage,
  PropertySummary
} from "@/lib/types";

const emailFields: Array<{ field: EmailToNotionField; label: string; hint: string }> = [
  { field: "subject", label: "Subject", hint: "建議對應 Notion title 欄位。" },
  { field: "from", label: "From", hint: "寄件者名稱或 email。" },
  { field: "to", label: "To", hint: "收件者或群組信箱。" },
  { field: "cc", label: "Cc", hint: "收件者副本，只寫入 email address。" },
  { field: "receivedAt", label: "Received At", hint: "建議對應 date 欄位。" },
  { field: "gmailUrl", label: "Gmail Link", hint: "原始 Gmail 連結，建議對應 URL 欄位。" },
  { field: "attachments", label: "Attachments", hint: "附件名稱清單。" },
  { field: "status", label: "Status", hint: "寫入預設處理狀態。" },
  { field: "category", label: "Category", hint: "寫入分類或部門。" }
];

const defaultMessage: EmailToNotionMessage = {
  subject: "測試信件：Email to Notion",
  from: "sender@example.com",
  to: "team@example.com",
  cc: "manager@example.com",
  receivedAt: "",
  body: "這是一封測試信，用來確認 email 內容可以寫入 Notion database。",
  gmailUrl: "https://mail.google.com/",
  attachments: ["quote.pdf", "photo.png"],
  status: "",
  category: ""
};

const emptyConfig: EmailToNotionConfig = {
  enabled: false,
  databaseId: "",
  mappings: [],
  defaultStatus: "",
  defaultCategory: ""
};

function formatTime(iso?: string) {
  if (!iso) return "尚未儲存";

  return new Date(iso).toLocaleString("zh-TW", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

function toDateTimeLocalValue(iso?: string) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const offset = date.getTimezoneOffset();
  const local = new Date(date.getTime() - offset * 60000);
  return local.toISOString().slice(0, 16);
}

function chooseProperty(
  properties: PropertySummary[],
  used: Set<string>,
  preferredTypes: PropertySummary["type"][],
  keywords: string[]
) {
  const exact = properties.find((property) =>
    !used.has(property.name) &&
    preferredTypes.includes(property.type) &&
    keywords.some((keyword) => property.name.toLowerCase().includes(keyword.toLowerCase()))
  );

  const fallback = properties.find((property) =>
    !used.has(property.name) &&
    preferredTypes.includes(property.type)
  );

  const chosen = exact ?? fallback;
  if (chosen) used.add(chosen.name);
  return chosen?.name ?? "";
}

function buildDefaultMappings(properties: PropertySummary[]): EmailToNotionMapping[] {
  const used = new Set<string>();
  const title = chooseProperty(properties, used, ["title"], ["subject", "title", "主旨", "標題", "名稱"]);
  const receivedAt = chooseProperty(properties, used, ["date"], ["received", "date", "time", "日期", "時間"]);
  const from = chooseProperty(properties, used, ["rich_text", "url"], ["from", "sender", "寄件"]);
  const to = chooseProperty(properties, used, ["rich_text"], ["to", "recipient", "收件者"]);
  const cc = chooseProperty(properties, used, ["rich_text"], ["cc", "副本", "收件者副本"]);
  const gmailUrl = chooseProperty(properties, used, ["url"], ["gmail", "url", "link", "連結"]);
  const status = chooseProperty(properties, used, ["status", "select"], ["status", "狀態"]);
  const category = chooseProperty(properties, used, ["select", "status", "multi_select"], ["category", "分類", "類別"]);

  return [
    ["subject", title],
    ["receivedAt", receivedAt],
    ["from", from],
    ["to", to],
    ["cc", cc],
    ["gmailUrl", gmailUrl],
    ["status", status],
    ["category", category]
  ]
    .filter(([, property]) => property)
    .map(([field, property]) => ({
      field: field as EmailToNotionField,
      property
    }));
}

function getPropertyOptions(properties: PropertySummary[], propertyName: string) {
  return properties.find((property) => property.name === propertyName)?.options ?? [];
}

function getMappedProperty(properties: PropertySummary[], mappings: EmailToNotionMapping[], field: EmailToNotionField) {
  const propertyName = mappings.find((mapping) => mapping.field === field)?.property;
  return properties.find((property) => property.name === propertyName);
}

function samplePayload(message: EmailToNotionMessage) {
  return JSON.stringify(
    {
      subject: message.subject,
      from: message.from,
      to: message.to,
      cc: message.cc,
      receivedAt: message.receivedAt || "2026-08-03T10:00:00.000Z",
      body: message.body,
      gmailUrl: message.gmailUrl,
      attachments: message.attachments,
      status: message.status,
      category: message.category
    },
    null,
    2
  );
}

function escapeScriptString(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function buildGmailAppsScript(input: {
  webhookUrl: string;
  webhookSecret: string;
  searchQuery: string;
  processedLabel: string;
  maxMessages: number;
}) {
  return `const WEBHOOK_URL = '${escapeScriptString(input.webhookUrl)}';
const WEBHOOK_SECRET = '${escapeScriptString(input.webhookSecret)}';
const SEARCH_QUERY = '${escapeScriptString(input.searchQuery)}';
const PROCESSED_LABEL = '${escapeScriptString(input.processedLabel)}';
const MAX_MESSAGES = ${Number.isFinite(input.maxMessages) ? Math.max(1, Math.floor(input.maxMessages)) : 10};

function syncGmailToNotion() {
  const processedLabel = getOrCreateLabel(PROCESSED_LABEL);
  const threads = GmailApp.search(SEARCH_QUERY, 0, Math.max(MAX_MESSAGES * 2, 10));
  const sentThreadIds = {};
  const recentMessages = [];

  threads.forEach((thread) => {
    thread.getMessages().forEach((message) => {
      recentMessages.push({ thread, message, date: message.getDate().getTime() });
    });
  });

  recentMessages
    .sort((a, b) => b.date - a.date)
    .slice(0, MAX_MESSAGES)
    .forEach((item) => {
      postEmailToNotion({
        subject: item.message.getSubject(),
        from: item.message.getFrom(),
        to: extractEmailAddresses(item.message.getTo()),
        cc: extractEmailAddresses(item.message.getCc()),
        receivedAt: item.message.getDate().toISOString(),
        body: item.message.getPlainBody(),
        gmailUrl: 'https://mail.google.com/mail/u/0/#all/' + item.thread.getId(),
        attachments: item.message.getAttachments().map((attachment) => attachment.getName())
      });

      sentThreadIds[item.thread.getId()] = item.thread;
    });

  Object.keys(sentThreadIds).forEach((threadId) => {
    sentThreadIds[threadId].addLabel(processedLabel);
  });
}

function postEmailToNotion(payload) {
  const headers = WEBHOOK_SECRET ? { 'x-email-to-notion-secret': WEBHOOK_SECRET } : {};
  const response = UrlFetchApp.fetch(WEBHOOK_URL, {
    method: 'post',
    contentType: 'application/json',
    headers,
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });

  const status = response.getResponseCode();
  if (status < 200 || status >= 300) {
    throw new Error('Email to Notion failed: ' + status + ' ' + response.getContentText());
  }
}

function extractEmailAddresses(value) {
  if (!value) return '';
  const matches = String(value).match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/gi);
  return matches ? matches.join('\\n') : String(value);
}

function getOrCreateLabel(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}

function installDailyTrigger() {
  ScriptApp.newTrigger('syncGmailToNotion')
    .timeBased()
    .everyDays(1)
    .atHour(9)
    .create();
}

function installEveryFiveMinutesTrigger() {
  ScriptApp.newTrigger('syncGmailToNotion')
    .timeBased()
    .everyMinutes(5)
    .create();
}

function deleteAllTriggers() {
  ScriptApp.getProjectTriggers().forEach((trigger) => {
    ScriptApp.deleteTrigger(trigger);
  });
}`;
}

export default function EmailToNotionPage() {
  const [databases, setDatabases] = useState<DatabaseSummary[]>([]);
  const [properties, setProperties] = useState<PropertySummary[]>([]);
  const [config, setConfig] = useState<EmailToNotionConfig>(emptyConfig);
  const [message, setMessage] = useState<EmailToNotionMessage>(defaultMessage);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [propertiesLoading, setPropertiesLoading] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [gmailSearchQuery, setGmailSearchQuery] = useState("in:inbox newer_than:1d -label:notion-synced");
  const [gmailProcessedLabel, setGmailProcessedLabel] = useState("notion-synced");
  const [gmailMaxMessages, setGmailMaxMessages] = useState(10);
  const [webhookSecretForScript, setWebhookSecretForScript] = useState("");

  const writableProperties = useMemo(
    () => properties.filter((property) => property.type !== "people" && property.type !== "relation"),
    [properties]
  );

  const statusProperty = useMemo(
    () => getMappedProperty(properties, config.mappings, "status"),
    [properties, config.mappings]
  );

  const categoryProperty = useMemo(
    () => getMappedProperty(properties, config.mappings, "category"),
    [properties, config.mappings]
  );

  const statusOptions = statusProperty?.options ?? [];
  const categoryOptions = categoryProperty?.options ?? [];
  const gmailAppsScript = useMemo(
    () => buildGmailAppsScript({
      webhookUrl,
      webhookSecret: webhookSecretForScript,
      searchQuery: gmailSearchQuery,
      processedLabel: gmailProcessedLabel,
      maxMessages: gmailMaxMessages
    }),
    [webhookUrl, webhookSecretForScript, gmailSearchQuery, gmailProcessedLabel, gmailMaxMessages]
  );

  async function api<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "Request failed.");
    return payload as T;
  }

  async function loadProperties(databaseId: string, resetMappings = false) {
    if (!databaseId) {
      setProperties([]);
      setConfig((current) => ({ ...current, databaseId: "", mappings: [] }));
      return;
    }

    setPropertiesLoading(true);
    setError("");
    try {
      const payload = await api<{ properties: PropertySummary[] }>(
        `/api/notion/databases/${encodeURIComponent(databaseId)}/properties`
      );
      setProperties(payload.properties);
      setConfig((current) => {
        const defaultMappings = resetMappings ? buildDefaultMappings(payload.properties) : current.mappings;
        const statusMapping = defaultMappings.find((mapping) => mapping.field === "status")?.property ?? "";
        const categoryMapping = defaultMappings.find((mapping) => mapping.field === "category")?.property ?? "";

        return {
          ...current,
          databaseId,
          mappings: defaultMappings,
          defaultStatus: resetMappings
            ? getPropertyOptions(payload.properties, statusMapping)[0] ?? ""
            : current.defaultStatus,
          defaultCategory: resetMappings
            ? getPropertyOptions(payload.properties, categoryMapping)[0] ?? ""
            : current.defaultCategory
        };
      });
    } catch (e) {
      setProperties([]);
      setError(e instanceof Error ? e.message : "欄位讀取失敗。");
    } finally {
      setPropertiesLoading(false);
    }
  }

  async function loadInitialData() {
    setLoading(true);
    setError("");
    try {
      const [databasePayload, configPayload] = await Promise.all([
        api<{ databases: DatabaseSummary[] }>("/api/notion/databases"),
        api<{ config: EmailToNotionConfig; webhookUrl: string }>("/api/email-to-notion/config")
      ]);
      const nextConfig = { ...emptyConfig, ...configPayload.config };
      setDatabases(databasePayload.databases);
      setConfig(nextConfig);
      setWebhookUrl(configPayload.webhookUrl);
      if (nextConfig.databaseId) await loadProperties(nextConfig.databaseId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "資料讀取失敗。");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setMessage((current) => ({
      ...current,
      receivedAt: current.receivedAt || new Date().toISOString()
    }));
    loadInitialData();
  }, []);

  function updateMapping(field: EmailToNotionField, property: string) {
    setConfig((current) => {
      const mappings = current.mappings.filter((mapping) => mapping.field !== field);
      if (property) mappings.push({ field, property });
      const nextConfig = { ...current, mappings };

      if (field === "status") {
        nextConfig.defaultStatus = getPropertyOptions(properties, property)[0] ?? "";
      }

      if (field === "category") {
        nextConfig.defaultCategory = getPropertyOptions(properties, property)[0] ?? "";
      }

      return nextConfig;
    });
  }

  function mappingProperty(field: EmailToNotionField) {
    return config.mappings.find((mapping) => mapping.field === field)?.property ?? "";
  }

  function updateMessage<K extends keyof EmailToNotionMessage>(key: K, value: EmailToNotionMessage[K]) {
    setMessage((current) => ({ ...current, [key]: value }));
  }

  function mappingChoices(field: EmailToNotionField) {
    if (field === "status") {
      return writableProperties.filter((property) => property.type === "status" || property.type === "select");
    }

    if (field === "category") {
      return writableProperties.filter((property) =>
        property.type === "select" || property.type === "status" || property.type === "multi_select"
      );
    }

    return writableProperties;
  }

  async function saveConfig() {
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const payload = await api<{ config: EmailToNotionConfig; webhookUrl: string }>("/api/email-to-notion/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config)
      });
      setConfig(payload.config);
      setWebhookUrl(payload.webhookUrl);
      setNotice("Email to Notion 設定已儲存。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "設定儲存失敗。");
    } finally {
      setLoading(false);
    }
  }

  async function sendTestMessage() {
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const payload = await api<{ page: { url: string } }>("/api/email-to-notion/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(message)
      });
      setNotice(`測試信已寫入 Notion：${payload.page.url}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "測試寫入失敗。");
    } finally {
      setLoading(false);
    }
  }

  async function copyWebhook() {
    await copyText(webhookUrl, "Webhook URL 已複製。");
  }

  async function copyGmailScript() {
    await copyText(gmailAppsScript, "Gmail Apps Script 已複製。");
  }

  async function copyText(text: string, successMessage: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(successMessage);
    } catch {
      const textArea = document.createElement("textarea");
      textArea.value = text;
      textArea.setAttribute("readonly", "true");
      textArea.style.position = "fixed";
      textArea.style.left = "-9999px";
      document.body.appendChild(textArea);
      textArea.select();
      if (document.execCommand("copy")) setNotice(successMessage);
      else setError("瀏覽器拒絕剪貼簿權限，請手動複製內容。");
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
            <div className="brand-subtitle">Email operations</div>
          </div>
        </div>

        <div className="sidebar-section">
          <div className="sidebar-label">Modules</div>
          <a className="nav-link" href="/"><span>Calendar Feed</span><span>01</span></a>
          <a className="nav-link active" href="/email-to-notion"><span>Email to Notion</span><span>02</span></a>
        </div>

        <div className="sidebar-section">
          <div className="sidebar-label">Email</div>
          <a className="nav-link" href="#connection">Connection</a>
          <a className="nav-link" href="#mapping">Mapping</a>
          <a className="nav-link" href="#gmail">Gmail Hook</a>
          <a className="nav-link" href="#webhook">Webhook</a>
          <a className="nav-link" href="#test">Test</a>
        </div>
      </aside>

      <section className="main">
        <header className="page-header">
          <div>
            <div className="eyebrow">Email intake studio</div>
            <h1 className="page-title">Mail to Notion</h1>
            <p className="page-copy">
              使用現有 Notion token 寫入指定 database。Gmail 自動化可由 Apps Script 或內部服務呼叫 webhook，這裡負責欄位 mapping 和寫入驗證。
            </p>
          </div>
          <div className="toolbar">
            <button className="btn" onClick={loadInitialData} disabled={loading}>Reload</button>
            <button className="btn btn-primary" onClick={saveConfig} disabled={loading || propertiesLoading}>Save Mapping</button>
          </div>
        </header>

        <div className="metrics-grid">
          <div className="metric-card">
            <div className="metric-label">Databases</div>
            <div className="metric-value">{loading && databases.length === 0 ? "..." : databases.length}</div>
            <div className="metric-note">可選目標資料庫</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Writable</div>
            <div className="metric-value">{writableProperties.length}</div>
            <div className="metric-note">不含 people / relation</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Mapped</div>
            <div className="metric-value">{config.mappings.length}</div>
            <div className="metric-note">email 欄位 mapping</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Webhook</div>
            <div className="metric-value">{config.enabled ? "On" : "Off"}</div>
            <div className="metric-note">Last saved {formatTime(config.updatedAt)}</div>
          </div>
        </div>

        {error && <div className="alert alert-error">{error}</div>}
        {notice && <div className="alert alert-success">{notice}</div>}

        <section id="connection" className="panel">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">Connection Settings</h2>
              <div className="panel-subtitle">選擇 email 要寫入的 Notion database。</div>
            </div>
            <span className={`status-badge ${config.enabled ? "status-available" : "status-disabled"}`}>
              {config.enabled ? "Enabled" : "Disabled"}
            </span>
          </div>

          <div className="panel-body">
            <div className="form-grid">
              <div className="field">
                <label className="label" htmlFor="target-database">Target Database</label>
                <select id="target-database" className="select" value={config.databaseId} onChange={(event) => loadProperties(event.target.value, true)}>
                  <option value="">{loading ? "Loading..." : "Select Notion database"}</option>
                  {databases.map((database) => (
                    <option key={database.id} value={database.id}>{database.title}</option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label className="label" htmlFor="default-status">Default Status</label>
                <select
                  id="default-status"
                  className="select"
                  value={config.defaultStatus ?? ""}
                  onChange={(event) => setConfig((current) => ({ ...current, defaultStatus: event.target.value }))}
                  disabled={!statusProperty || statusOptions.length === 0}
                >
                  <option value="">{statusProperty ? "No default" : "先在 Mapping 選 Status 欄位"}</option>
                  {config.defaultStatus && !statusOptions.includes(config.defaultStatus) && (
                    <option value={config.defaultStatus}>不在 DB 選項內：{config.defaultStatus}</option>
                  )}
                  {statusOptions.map((option) => (
                    <option key={option} value={option}>{option}</option>
                  ))}
                </select>
                <div className="hint">來源：{statusProperty ? `${statusProperty.name} (${statusProperty.type})` : "尚未對應 Notion 欄位"}</div>
              </div>

              <div className="field">
                <label className="label" htmlFor="default-category">Default Category</label>
                <select
                  id="default-category"
                  className="select"
                  value={config.defaultCategory ?? ""}
                  onChange={(event) => setConfig((current) => ({ ...current, defaultCategory: event.target.value }))}
                  disabled={!categoryProperty || categoryOptions.length === 0}
                >
                  <option value="">{categoryProperty ? "No default" : "先在 Mapping 選 Category 欄位"}</option>
                  {config.defaultCategory && !categoryOptions.includes(config.defaultCategory) && (
                    <option value={config.defaultCategory}>不在 DB 選項內：{config.defaultCategory}</option>
                  )}
                  {categoryOptions.map((option) => (
                    <option key={option} value={option}>{option}</option>
                  ))}
                </select>
                <div className="hint">來源：{categoryProperty ? `${categoryProperty.name} (${categoryProperty.type})` : "尚未對應 Notion 欄位"}</div>
              </div>

              <label className="switch-row field full">
                <input type="checkbox" checked={config.enabled} onChange={(event) => setConfig((current) => ({ ...current, enabled: event.target.checked }))} />
                Enable email webhook
              </label>
            </div>
          </div>
        </section>

        <section id="mapping" className="panel">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">Property Mapping</h2>
              <div className="panel-subtitle">把 email 欄位對應到已存在的 Notion properties。</div>
            </div>
            {propertiesLoading && <span className="status-badge status-disabled">Loading</span>}
          </div>

          <div className="panel-body">
            {writableProperties.length > 0 ? (
              <div className="filter-list">
                {emailFields.map((item) => (
                  <div key={item.field} className="mapping-row">
                    <div>
                      <div className="mapping-name">{item.label}</div>
                      <div className="mapping-key">{item.field}</div>
                    </div>

                    <select className="select" value={mappingProperty(item.field)} onChange={(event) => updateMapping(item.field, event.target.value)}>
                      <option value="">Do not sync</option>
                      {mappingChoices(item.field).map((property) => (
                        <option key={property.name} value={property.name}>{property.name} ({property.type})</option>
                      ))}
                    </select>

                    <div className="hint">{item.hint}</div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty-state">請先選擇 Notion database。</div>
            )}
          </div>
        </section>

        <section id="gmail" className="panel">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">Gmail Hook</h2>
              <div className="panel-subtitle">用 Google Apps Script 定時讀取 Gmail，並送到目前的 webhook。</div>
            </div>
            <button className="btn" onClick={copyGmailScript} disabled={!webhookUrl}>Copy Script</button>
          </div>

          <div className="panel-body">
            <div className="form-grid two">
              <div className="field full">
                <label className="label" htmlFor="gmail-query">Gmail Search Query</label>
                <input
                  id="gmail-query"
                  className="input"
                  value={gmailSearchQuery}
                  onChange={(event) => setGmailSearchQuery(event.target.value)}
                />
                <div className="hint">建議保留 `-label:notion-synced`，避免同一封信重複寫入 Notion。</div>
              </div>

              <div className="field">
                <label className="label" htmlFor="gmail-label">Processed Label</label>
                <input
                  id="gmail-label"
                  className="input"
                  value={gmailProcessedLabel}
                  onChange={(event) => setGmailProcessedLabel(event.target.value)}
                />
              </div>

              <div className="field">
                <label className="label" htmlFor="gmail-max">Max Messages Per Run</label>
                <input
                  id="gmail-max"
                  className="input"
                  type="number"
                  min="1"
                  max="50"
                  value={gmailMaxMessages}
                  onChange={(event) => setGmailMaxMessages(Number(event.target.value))}
                />
              </div>

              <div className="field full">
                <label className="label" htmlFor="webhook-secret-script">Webhook Secret for Script</label>
                <input
                  id="webhook-secret-script"
                  className="input"
                  type="password"
                  value={webhookSecretForScript}
                  onChange={(event) => setWebhookSecretForScript(event.target.value)}
                  placeholder="如果 .env.local 有 EMAIL_TO_NOTION_WEBHOOK_SECRET，這裡要填同一組"
                />
                <div className="hint">這個值只用來產生 Apps Script，不會儲存在瀏覽器或後端。</div>
              </div>
            </div>

            <div className="alert alert-warning" style={{ margin: "16px 0" }}>
              Gmail 無法呼叫 `localhost`。要讓 Apps Script 正常送信件，Webhook URL 必須是公司內網可連或公開 HTTPS 網址。
            </div>

            <pre className="code-block">{gmailAppsScript}</pre>
          </div>
        </section>

        <section id="webhook" className="panel">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">Webhook</h2>
              <div className="panel-subtitle">外部服務可將 email JSON POST 到這個端點。</div>
            </div>
            <button className="btn" onClick={copyWebhook} disabled={!webhookUrl}>Copy URL</button>
          </div>

          <div className="panel-body">
            <div className="url-row">
              <input className="input mono truncate" readOnly value={webhookUrl} />
            </div>
            <div className="alert alert-warning" style={{ margin: "12px 0 0" }}>
              本機 URL 只能在這台電腦測試。部署到公開 HTTPS 網址後，Gmail Apps Script 或公司內部服務才可以呼叫。
            </div>
          </div>
        </section>

        <section id="test" className="split-layout">
          <div className="panel">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">Send Test Email</h2>
                <div className="panel-subtitle">送一筆測試 payload 到 Notion，確認 mapping 是否正確。</div>
              </div>
            </div>

            <div className="panel-body">
              <div className="form-grid two">
                <div className="field">
                  <label className="label" htmlFor="subject">Subject</label>
                  <input id="subject" className="input" value={message.subject} onChange={(event) => updateMessage("subject", event.target.value)} />
                </div>
                <div className="field">
                  <label className="label" htmlFor="from">From</label>
                  <input id="from" className="input" value={message.from ?? ""} onChange={(event) => updateMessage("from", event.target.value)} />
                </div>
                <div className="field">
                  <label className="label" htmlFor="to">To</label>
                  <input id="to" className="input" value={message.to ?? ""} onChange={(event) => updateMessage("to", event.target.value)} />
                </div>
                <div className="field">
                  <label className="label" htmlFor="cc">Cc</label>
                  <input id="cc" className="input" value={message.cc ?? ""} onChange={(event) => updateMessage("cc", event.target.value)} />
                </div>
                <div className="field">
                  <label className="label" htmlFor="received-at">Received At</label>
                  <input
                    id="received-at"
                    className="input"
                    type="datetime-local"
                    value={toDateTimeLocalValue(message.receivedAt)}
                    onChange={(event) => updateMessage("receivedAt", event.target.value ? new Date(event.target.value).toISOString() : "")}
                  />
                </div>
                <div className="field">
                  <label className="label" htmlFor="gmail-url">Gmail URL</label>
                  <input id="gmail-url" className="input" value={message.gmailUrl ?? ""} onChange={(event) => updateMessage("gmailUrl", event.target.value)} />
                </div>
                <div className="field">
                  <label className="label" htmlFor="status">Status</label>
                  <select
                    id="status"
                    className="select"
                    value={message.status ?? ""}
                    onChange={(event) => updateMessage("status", event.target.value)}
                    disabled={!statusProperty || statusOptions.length === 0}
                  >
                    <option value="">Use default status</option>
                    {statusOptions.map((option) => (
                      <option key={option} value={option}>{option}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="label" htmlFor="category">Category</label>
                  <select
                    id="category"
                    className="select"
                    value={message.category ?? ""}
                    onChange={(event) => updateMessage("category", event.target.value)}
                    disabled={!categoryProperty || categoryOptions.length === 0}
                  >
                    <option value="">Use default category</option>
                    {categoryOptions.map((option) => (
                      <option key={option} value={option}>{option}</option>
                    ))}
                  </select>
                </div>
                <div className="field full">
                  <label className="label" htmlFor="body">Body</label>
                  <textarea id="body" className="textarea" value={message.body ?? ""} onChange={(event) => updateMessage("body", event.target.value)} />
                  <div className="hint">信件內容會寫到 Notion page 內文，不再寫進 database 欄位。</div>
                </div>
              </div>

              <div className="toolbar" style={{ justifyContent: "flex-end", marginTop: 16 }}>
                <button className="btn btn-primary" onClick={sendTestMessage} disabled={loading}>Send Test to Notion</button>
              </div>
            </div>
          </div>

          <aside className="request-card">
            <div className="eyebrow" style={{ color: "#ffffff" }}>Sample Payload</div>
            <pre className="code-block">{samplePayload(message)}</pre>
          </aside>
        </section>
      </section>
    </main>
  );
}
