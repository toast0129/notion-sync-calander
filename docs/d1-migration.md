# Redis → Cloudflare D1

Next.js 留在 Vercel，QStash 繼續每五分鐘呼叫原本 `/api/sync`。
D1 透過 Cloudflare REST API 存放設定、壓縮 ICS、同步時間、記錄與同步鎖。
不變更行事曆 UUID、網址、事件 UID 或 Notion Integration。

## 目前準備進度

- Cloudflare 帳戶已建立免費 `notion-calendar` D1 資料庫。
- `migrations/d1/0001.sql` 已在雲端主控台成功執行。
- 經使用者同意，已建立指定帳戶 D1 Write 權杖，存入本機 `.env.local` 與
  Vercel Production；三個連線變數均以 Secret 類型儲存。
- 實際 Cloudflare REST 連線、資料表查詢與暫時同步鎖讀寫/釋放已通過。
- 2026-12-01 Redis 已恢復讀取；11 個原始設定已從正式 API 備份，舊訂閱 ICS 全數可讀。
- 本機沒有 Redis URL/Token，使用 `scripts/export-website-backup.mjs` 讀取原始設定、舊 ICS、Email mapping、最近 30 筆記錄；匯出前後確認設定未變。
- 完整備份已匯入 D1，逐筆讀回比對成功，`migration:ready=true`。
- 本機正式建置使用 D1 驗證通過：11 個設定、Email mapping、11 份 ICS 與來源逐字相同、11 個 ETag 條件式請求皆回 304。
- 使用者完成 Vercel 驗證後，正式環境已設 STORAGE_BACKEND=d1、STORAGE_READ_ONLY=false，`038e433` 已部署並指向原正式網域。
- 切換後正式網站 11 個設定與 Email mapping 比對相同；11 份舊 ICS 內容與備份完全一致、11 個 ETag 條件式請求皆回 304。
- 2026-12-01 台灣時間 12:00、12:05，兩輪實際 QStash 排程已在 D1 完成，間隔 297.849 秒，11 個行事曆全部健康。
- 第二輪內容未變，11 份 ICS 快取記錄均未重寫；第二輪後原網址及 304 再驗證通過。細節見用量優化上線紀錄。

## 環境變數

Vercel Production 與本機一次性搬移環境需要：

```env
STORAGE_BACKEND=redis
CLOUDFLARE_ACCOUNT_ID=<account ID>
CLOUDFLARE_D1_DATABASE_ID=<database UUID>
CLOUDFLARE_D1_API_TOKEN=<server-only API token>
```

Token 只授予指定帳戶的 D1 編輯權限，不授予 DNS、網域或其他服務權限。
不要使用 Global API Key、`NEXT_PUBLIC_` 變數，也不要提交憑證或備份。
新增 D1 憑證本身不會切換服務。只有 `STORAGE_BACKEND=d1` 才會啟用。
指定 D1 但缺憑證、未匯入或未驗證時，會報錯並停止，絕不退回空白本機資料。

## 搬移步驟（Node 22.18 以上）

1. 確認原 Redis 可讀，並保留原憑證。若仍達用量上限，先停在這裡。
2. 讓最新程式上線，暫設 `STORAGE_READ_ONLY=true` 並重新部署，防止搬移期間設定被更動。
3. 在 `.env.local` 放入既有 Redis 與新的 D1 連線資訊。不要改 Notion Token。
4. 執行以下指令。`schema` 可重複執行；`export` 不覆寫既有備份；`import` 拒絕覆寫非空 D1。

```powershell
node --env-file=.env.local scripts/d1-migrate.mjs schema
node --env-file=.env.local scripts/d1-migrate.mjs export
node --env-file=.env.local scripts/d1-migrate.mjs import
```

備份寫入被 Git 忽略的 `data/redis-d1-backup.json`，包含所有訂閱設定、Email mapping、
存在的快取與狀態，以及最多 100 筆記錄。匯出會取得 Redis 同步鎖並重讀設定，
若設定改變或讀取失敗就停止。不能以截圖或自行建立新 UUID 當作原始設定。
匯入會逐筆讀回比對，完成後才寫入 `migration:ready` 標記。

若本機沒有來源 Redis 憑證，但正式 API 已恢復，可改用：

```powershell
node scripts/export-website-backup.mjs https://notion-sync-calander.vercel.app
node --env-file=.env.local scripts/d1-migrate.mjs import
node scripts/verify-storage-cutover.mjs http://localhost:3001 --exact
```

此替代匯出保留 API 原始設定和 Email mapping，重建快取 metadata，未保留來源內容 hash（下一次同步重新建立）。
失敗、空白 ICS、ID／URL 不符、匯出期間設定改變都停止，且不覆寫既有備份。

5. 確認匯出後設定未再被更動，將 Production 改為 `STORAGE_BACKEND=d1`，
   移除 `STORAGE_READ_ONLY`，重新部署。Redis 保持原狀作為回復來源。
6. 驗證 `/api/feeds` 的原 ID/URL、Email mapping、舊 `.ics` 訂閱 URL，
   再觀察一次 QStash 排程，確認成功時間與記錄更新。切換成功後，先保留備份與 Redis。

## 回復與限制

尚未在 D1 修改設定時，可將 backend 改回 `redis` 並重新部署；Redis 額度仍須可用。
D1 已有新設定後不可直接回切，需先備份並同步差異，避免丟失修改。
匯入完成前勿啟用 D1；設定指向空白 D1 會停止服務，不會把原行事曆當成已刪除。
若匯入後讀回驗證失敗，保留資料供調查，勿強制標記 ready 或重複覆蓋。

D1 免費方案仍有每日讀寫與容量上限，超限須等額度恢復；沒有自動升級設定。
費率以 [Cloudflare 官方說明](https://developers.cloudflare.com/d1/platform/pricing/) 為準。
