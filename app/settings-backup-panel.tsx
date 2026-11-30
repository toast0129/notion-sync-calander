"use client";

import { useState } from "react";
import { MAX_BACKUP_BYTES, parseSettingsBackup, type SettingsBackup } from "@/lib/settings-backup";
import type { CalendarFeed } from "@/lib/types";

function savedTime(value: string) { return new Date(value).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" }); }
function download(backup: SettingsBackup) {
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `notion-calendar-settings-${backup.savedAt.replace(/[:.]/g, "-")}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function FeedSettingsDetails({ feed }: { feed: CalendarFeed }) {
  return <details className="backup-details">
    <summary>查看設定</summary>
    <dl>
      <dt>日期 / 標題欄位</dt><dd>{feed.dateProperty} / {feed.titleProperty}</dd>
      <dt>地點欄位</dt><dd>{feed.locationProperty || "無"}</dd>
      <dt>附註欄位</dt><dd>{feed.descriptionProperties.join("、") || "無"}</dd>
      <dt>同步間隔</dt><dd>{feed.refreshRate / 60} 分鐘{feed.disabled ? "（停用）" : ""}</dd>
      <dt>篩選條件（{feed.filterMode === "or" ? "任一符合" : "全部符合"}）</dt>
      <dd>{feed.filters.length ? <ul>{feed.filters.map((filter, index) => <li key={index}>{filter.property} · {filter.operator.replace(/_/g, " ")} · {String(filter.value)}</li>)}</ul> : "無"}</dd>
    </dl>
  </details>;
}

export default function SettingsBackupPanel({ backup, previous, backupError, backupMode, serverAvailable, onRestored }: {
  backup: SettingsBackup | null; previous: SettingsBackup | null; backupError: string;
  backupMode: boolean; serverAvailable: boolean; onRestored: () => Promise<void>;
}) {
  const [candidate, setCandidate] = useState<SettingsBackup | null>(null);
  const [message, setMessage] = useState("");
  const [fileError, setFileError] = useState("");
  const [restoring, setRestoring] = useState(false);

  async function chooseFile(file?: File) {
    if (!file) return;
    setFileError(""); setMessage(""); setCandidate(null);
    try {
      if (file.size > MAX_BACKUP_BYTES) throw new Error("備份檔案不得超過 1 MB。");
      setCandidate(parseSettingsBackup(await file.text()));
    } catch { setFileError("無法讀取備份，請選擇本網站匯出的 JSON 檔案（上限 1 MB）。"); }
  }

  async function restore() {
    if (!candidate || !serverAvailable || restoring) return;
    setRestoring(true); setFileError(""); setMessage("");
    try {
      const response = await fetch("/api/feeds/restore", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(candidate) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "還原失敗，備份仍保留在本機。");
      setMessage(`已補回 ${result.restored} 個行事曆，${result.skipped} 個設定已存在。${result.conflicts.length ? `以下行事曆與網站設定不同，已保留網站版本：${result.conflicts.join("、")}。` : "原 ID 與訂閱網址保持不變。"}`);
      await onRestored();
    } catch (error) { setFileError(error instanceof Error ? error.message : "還原失敗。"); }
    finally { setRestoring(false); }
  }

  const sameOrigin = candidate && typeof window !== "undefined" && candidate.sourceOrigin === window.location.origin;
  return <section className="panel" aria-labelledby="settings-backup-title">
    <div className="panel-header"><div>
      <h2 className="panel-title" id="settings-backup-title">設定備份與還原</h2>
      <div className="panel-subtitle">成功讀取或儲存後，自動備份行事曆設定到此瀏覽器。可下載 JSON 留存，不含 Notion Token 或事件內容。</div>
    </div></div>
    <div className="panel-body">
      {backupMode && <div className="alert alert-warning" role="status">目前顯示本機備份，非網站即時狀態。可查看、複製及下載設定；網站恢復後按 Reload 重新讀取。</div>}
      <p className="hint">{backup ? `備份時間：${savedTime(backup.savedAt)}（台灣時間），共 ${backup.feeds.length} 個行事曆。` : "此瀏覽器尚無可用備份。需先成功讀取一次網站設定，才會建立自動備份。"}</p>
      {backupError && <p className="alert alert-warning" role="status">{backupError}</p>}
      <div className="toolbar">
        <button className="btn" disabled={!backup} onClick={() => backup && download(backup)}>下載設定備份</button>
        <button className="btn" disabled={!previous} onClick={() => previous && download(previous)}>下載上一版備份</button>
        <label className="btn backup-file-label">匯入設定備份<input aria-label="匯入設定備份 JSON" type="file" accept=".json,application/json" disabled={restoring} onChange={event => { void chooseFile(event.target.files?.[0]); event.target.value = ""; }} /></label>
      </div>
      <p className="hint">清除網站資料或使用無痕模式可能失去瀏覽器備份；下載檔案後請另外保存。備份只包含此頁行事曆設定，不含 Email to Notion 設定。</p>
      {candidate && <div className="backup-preview">
        <h3>還原預覽</h3>
        <p className="hint">來源：{candidate.sourceOrigin} · {savedTime(candidate.savedAt)} · {candidate.feeds.length} 個行事曆</p>
        <p>只補回缺少的行事曆；既有行事曆會保留，設定不同時會列出衝突。原 ID 與訂閱網址保持不變。</p>
        {candidate.feeds.map(feed => <div className="backup-preview-feed" key={feed.id}><strong>{feed.name}</strong><div className="hint">資料庫：{feed.databaseId}</div><div className="hint">訂閱網址：{feed.calendarUrl}</div><FeedSettingsDetails feed={feed} /></div>)}
        {!serverAvailable && <p className="alert alert-warning">網站資料庫目前無法讀取。可以先查看備份；恢復連線並按 Reload 後，才能安全還原。</p>}
        {!sameOrigin && <p className="alert alert-warning">此備份來自不同網站，僅供查看，無法在這裡沿用原訂閱網址還原。</p>}
        <div className="toolbar"><button className="btn btn-primary" disabled={!serverAvailable || !sameOrigin || restoring || !candidate.feeds.length} onClick={restore}>{restoring ? "還原中…" : "確認補回行事曆"}</button><button className="btn" disabled={restoring} onClick={() => setCandidate(null)}>關閉預覽</button></div>
      </div>}
      {message && <p className="alert alert-success" role="status">{message}</p>}
      {fileError && <p className="alert alert-error" role="alert">{fileError}</p>}
    </div>
  </section>;
}
