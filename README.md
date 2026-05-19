# Notion Calendar Feed

這是一個 Next.js 網頁系統，可以把 Notion Database 轉成可訂閱的 iCalendar / ICS feed，讓 Google Calendar 或 Apple Calendar 透過網址訂閱。

## 專案架構

```txt
app/
  api/
    calendar-feed/[feedId]/route.ts
    feeds/route.ts
    feeds/[feedId]/route.ts
    notion/databases/route.ts
    notion/databases/[databaseId]/properties/route.ts
  globals.css
  layout.tsx
  page.tsx
lib/
  env.ts
  ics.ts
  notion.ts
  store.ts
  types.ts
data/
  feeds.json        # 執行時自動建立
.env.example
package.json
```

## 安裝指令

```bash
npm install
cp .env.example .env.local
npm run dev
```

開啟：

```txt
http://localhost:3000
```

## 環境變數

`.env.example`：

```env
NOTION_TOKEN=
NEXT_PUBLIC_BASE_URL=http://localhost:3000
```

正式環境請把 `NEXT_PUBLIC_BASE_URL` 設成可公開存取的 HTTPS 網址，例如：

```env
NEXT_PUBLIC_BASE_URL=https://calendar.example.com
```

Google Calendar 和 Apple Calendar 必須能從公開網路讀取 `.ics` feed URL。

## Notion 設定方式

1. 到 Notion 建立一個 Integration。
2. 複製 Internal Integration Secret。
3. 在 `.env.local` 填入：

```env
NOTION_TOKEN=secret_xxx
```

4. 打開要同步的 Notion Database。
5. 在 Notion 的分享設定中，把該 Database 分享給 Integration。
6. 修改 `.env.local` 後，重新啟動 Next.js server。

如果 Database 沒有分享給 Integration，系統會顯示：

```txt
No access to database. Share it with your Notion integration.
```

## 主要功能

- 讀取使用者 Integration 可存取的 Notion Database
- 讀取 Database properties
- 建立 Calendar Feed
- 更新 Calendar Feed
- 刪除 Calendar Feed
- 產生唯一 ICS feed URL
- 支援 Google Calendar / Apple Calendar 訂閱
- 支援 Notion-like filters
- 支援 all-day event 與 timed event
- Notion date 沒有 end date 時，預設 timed event 長度為 1 小時

## API 說明

### 取得 Notion Database 清單

```http
GET /api/notion/databases
```

回傳 Integration 可存取的 database 清單。

### 取得 Database Properties

```http
GET /api/notion/databases/:databaseId/properties
```

支援的 Notion 欄位型別：

- `title`
- `date`
- `rich_text`
- `select`
- `multi_select`
- `people`
- `relation`
- `status`
- `checkbox`
- `url`

### 建立 Calendar Feed

```http
POST /api/feeds
Content-Type: application/json
```

範例：

```json
{
  "name": "Toast",
  "databaseId": "notion_database_id",
  "refreshRate": 300,
  "dateProperty": "Date",
  "titleProperty": "Name",
  "locationProperty": "地點",
  "descriptionProperties": ["資料連結", "類別", "備註", "項目", "參與人"],
  "filters": [
    {
      "property": "參與人",
      "operator": "contains",
      "value": "Toast"
    }
  ]
}
```

### 取得 Feed 清單

```http
GET /api/feeds
```

### 更新 Feed

```http
PUT /api/feeds/:feedId
```

### 刪除 Feed

```http
DELETE /api/feeds/:feedId
```

### ICS Calendar Feed

```http
GET /api/calendar-feed/:feedId.ics
```

回傳：

```http
Content-Type: text/calendar; charset=utf-8
```

## ICS 欄位對應

每一筆 Notion page 會轉成一個 calendar event。

| ICS 欄位 | Notion 來源 |
| --- | --- |
| `SUMMARY` | Title property |
| `DTSTART` / `DTEND` | Date property |
| `LOCATION` | Location property |
| `DESCRIPTION` | Description properties 組合內容 |
| `URL` | Notion page URL |
| `UID` | Notion page ID |
| `LAST-MODIFIED` | Notion last edited time |

日期規則：

- 如果 Notion date 有 end date，使用 end date。
- 如果沒有 end date，timed event 預設長度為 1 小時。
- 如果是 all-day event，輸出 ICS `VALUE=DATE` 格式。

## 篩選器規則

### Text / Title / Rich Text / URL

- `contains`
- `does_not_contain`
- `equals`
- `does_not_equal`

### Select / Status

- `equals`
- `does_not_equal`

### Multi Select / People / Relation

- `contains`
- `does_not_contain`

### Checkbox

- `equals true`
- `equals false`

### Date

- `before`
- `after`
- `on_or_before`
- `on_or_after`
- `is_empty`
- `is_not_empty`

## 使用流程

1. 進入系統首頁。
2. 選擇 Notion Database。
3. 系統會自動載入該 Database 的 properties。
4. 設定：
   - Date property
   - Title property
   - Location property
   - Description properties
5. 加入篩選條件。
6. 點擊 Save。
7. 系統會產生 Calendar Feed URL。
8. 到 My Calendars 表格複製 URL。
9. 將 URL 加到 Google Calendar 或 Apple Calendar。

## 篩選範例

個人活動：

```txt
Where 參與人 contains Toast
```

全體活動：

```txt
Where 類別 equals 全體
```

專案活動：

```txt
Where 專案 contains 某專案名稱
```

排除已取消活動：

```txt
Where 狀態 does_not_equal 已取消
```

## Google Calendar 訂閱方式

1. 開啟 Google Calendar。
2. 在左側 Other calendars 旁邊點擊 `+`。
3. 選擇 From URL。
4. 貼上系統產生的 `.ics` Calendar Feed URL。
5. 點擊 Add calendar。

注意：Google Calendar 會快取訂閱行事曆。即使系統 feed refresh rate 設得很短，Google Calendar 實際更新仍可能延遲數小時。

## Apple Calendar 訂閱方式

1. 開啟 Apple Calendar。
2. 選擇 File > New Calendar Subscription。
3. 貼上系統產生的 `.ics` Calendar Feed URL。
4. 設定 Auto-refresh。
5. 點擊 Subscribe。

## 錯誤處理

系統已處理以下情況：

- `NOTION_TOKEN` 未設定
- Notion token 無效
- Notion API timeout
- Database ID 無效
- Database 未分享給 Integration
- 日期欄位不存在
- Title 欄位不存在
- Filter 欄位不存在
- Feed 被停用
- ICS feed 沒有活動
- Google Calendar 快取造成更新延遲

## 資料儲存

目前 feed 設定會儲存在：

```txt
data/feeds.json
```

這適合本機開發與 MVP。之後可以把 `lib/store.ts` 替換成 PostgreSQL、SQLite 或其他資料庫實作。

## 開發指令

```bash
npm run dev
npm run typecheck
npm run build
```
