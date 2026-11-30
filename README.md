# Notion Calendar Feed

背景同步與部署設定見 [docs/background-sync.md](docs/background-sync.md)。網站端使用伺服器排程，每五分鐘檢查更新，並保存上次成功的 ICS；設定 QStash 後才會啟用背景執行。

免費 D1 儲存與安全搬移步驟見 [docs/d1-migration.md](docs/d1-migration.md)。搬移驗證完成後才切換 backend，保留原訂閱網址。

瀏覽器自動備份與 JSON 匯出／還原操作見 [docs/settings-backup.md](docs/settings-backup.md)。資料庫暫時無法讀取時，可查看此瀏覽器先前保存的行事曆設定。

這是一個 Next.js Web App，用來把 Notion Database 轉成可被 Google Calendar / Apple Calendar 訂閱的 ICS 行事曆 feed。另有 `Email to Notion` 模組，可先用 webhook 把 email JSON 寫入 Notion database。

## 安裝與啟動

```bash
npm install
copy .env.example .env.local
npm run dev
```

開啟：

```txt
http://localhost:3000
```

## 環境變數

```env
NOTION_TOKEN=
NEXT_PUBLIC_BASE_URL=http://localhost:3000
EMAIL_TO_NOTION_WEBHOOK_SECRET=
```

`EMAIL_TO_NOTION_WEBHOOK_SECRET` 可留空。本機測試時不需要；部署到外網後建議設定，避免外部任意寫入你的 Notion database。

## 主要頁面

- `/`：Notion Calendar Feed 設定與 My Calendars。
- `/email-to-notion`：Email to Notion 設定、欄位 mapping、測試寫入。

## Calendar Feed 流程

1. 建立 Notion Integration，取得 token。
2. 把 Notion Database 分享給 Integration。
3. 在首頁選擇 database。
4. 設定日期欄位、標題欄位、描述欄位與 filters。
5. 儲存後取得 `.ics` URL。
6. 把 URL 加到 Google Calendar 或 Apple Calendar。

## Email to Notion 流程

目前版本會沿用 `NOTION_TOKEN`，把 email payload 寫入指定 Notion database。Gmail 掛勾採用 Google Apps Script：Apps Script 在 Gmail 帳號內定時讀信，再呼叫本系統的 webhook。

操作：

1. 進入 `/email-to-notion`。
2. 選擇目標 Notion database。
3. 把 `Subject` 對應到 Notion title 欄位。
4. 視需求對應 `From`、`To`、`Cc`、`Received At`、`Gmail Link`、`Status`、`Category`。
5. `Body` 不需要對應 database 欄位；信件內容會寫到 Notion page 內文。
6. 勾選 `Enable email webhook`。
7. 按 `Save Mapping`。
8. 用 `Send Test to Notion` 測試是否成功建立 Notion page。

Gmail 掛勾：

1. 在 `/email-to-notion` 打開 `Gmail Hook` 區塊。
2. 設定 `Gmail Search Query`，例如 `in:inbox newer_than:1d`。
3. Script 會用 Gmail message ID 記錄已處理信件，避免重複寫入。
4. 設定 `Max Messages Per Run`，例如 10 代表每次抓最近 10 封 email message。
5. 如果 `.env.local` 有設定 `EMAIL_TO_NOTION_WEBHOOK_SECRET`，在 `Webhook Secret for Script` 填入同一組 secret。
6. 按 `Copy Script`。
7. 到 [Google Apps Script](https://script.google.com/) 建立新專案，貼上程式碼。
8. 先手動執行 `syncGmailToNotion`，同意 Gmail 與外部連線授權。
9. 確認 Notion 有新增資料後，執行 `installEveryFiveMinutesTrigger` 建立 5 分鐘同步排程。

注意：Gmail Apps Script 無法呼叫 `localhost`。正式使用時，`NEXT_PUBLIC_BASE_URL` 必須是公司內網可連或公開 HTTPS 網址。

Webhook：

```http
POST /api/email-to-notion/messages
Content-Type: application/json
```

範例：

```json
{
  "subject": "客戶詢價",
  "from": "customer@example.com",
  "to": "sales@example.com",
  "cc": "manager@example.com",
  "receivedAt": "2026-08-03T10:00:00.000Z",
  "body": "客戶詢問設備報價與交期。",
  "gmailUrl": "https://mail.google.com/",
  "attachments": ["quote.pdf"],
  "status": "待整理",
  "category": "業務"
}
```

如果有設定 `EMAIL_TO_NOTION_WEBHOOK_SECRET`，呼叫時需加 header：

```http
x-email-to-notion-secret: your_secret
```

## 驗證指令

## 行事曆 Filter Match Mode

Calendar Feed 的 filters 支援兩種模式：

- `All filters must match (AND)`：所有條件都符合才顯示。
- `Any filter can match (OR)`：任一條件符合就顯示。

例如同一個人可能在 Notion 會議裡是 `負責人` 或 `參與人員`，可設定兩個 contains 條件並選 OR。

```bash
npm run typecheck
npm run build
```
