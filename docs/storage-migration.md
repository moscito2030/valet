# 正規化儲存維護手冊

Neon 上的賽事、牌組、成績和逐副留言已遷移到正規化表。應用程式及維護工具要求 `bridge_storage_switch` 的 `id = 1` 列為 `normalized`。開關表或列不存在，或模式不是 `normalized` 時，賽事儲存停止讀寫，API 回傳 503「正規化儲存尚未啟用，暫停讀寫。請聯絡站台管理員。」舊格式與一次性資料搬移工具均已退役。

## 結構安裝與開關

```bash
npm run db:migrate
```

結構遷移可重複執行。它建立正規化表、登入限流及討論管理所需的表，並保留開關原狀。既有資料庫先確認開關為 `normalized`。若開關缺失或異常，先核對目標資料庫與正規化資料，再從已驗證的設定恢復該列。單獨建立開關列不會搬移資料。

只有已確認全新的空資料庫，才在安裝結構後初始化開關：

```sql
INSERT INTO bridge_storage_switch (id, mode) VALUES (1, 'normalized')
ON CONFLICT (id) DO NOTHING;
```

`bridge_events` 和 `bridge_discussions` 的舊逐副留言列保留為唯讀歷史備份。現有資料表不會被改名、變更結構或刪除。`bridge_discussions` 的 `global`、`block:*` 和 `limit:*` 列仍供討論管理讀寫。登入限流仍使用 `bridge_login_limits`。舊表水位檢查已移除，正規化儲存可獨立於歷史賽事表運作。

合併賽段、場館整理與逐副公開的歷史工具已退役。既有賽事轉址與原牌序繼續保留。

## 分桌儲存初始化

全新空庫初始化開關後，執行 `npm run db:migrate-per-table -- --dry-run`，再用 `npm run db:migrate-per-table -- --apply` 安裝分桌結構並設定啟用時間。已啟用的資料庫會直接略過。若有賽事或賽段但尚未啟用分桌儲存，指令會停止。舊分桌搬移與快照回填已退役。

## 單一賽事的賽段設定轉換

`scripts/upgrade-stage-settings.mjs` 供已啟用分桌儲存、已核對舊資料分布的賽事使用。執行前先核對目標賽事及備份，避免與賽段編輯同時進行。用 Node 24，資料庫模式只從環境的 `VALET_DATABASE_URL` 連線。下列 `ID` 表示完整賽事 ID，`BEFORE` 與 `AFTER` 為私人備份目錄內的絕對檔案路徑。

```sh
node scripts/upgrade-stage-settings.mjs --id "$ID" --dry-run
node scripts/upgrade-stage-settings.mjs --id "$ID" --file "$BEFORE" --out "$AFTER"
```

預設資料庫試跑使用唯讀交易。`--file` 只讀取 `valet-rows-1` 匯出檔，不連資料庫。有 `--out` 才另存新檔，拒絕覆蓋。限 `/home/box/valet-backups` 下的自有目錄 0700、檔案 0600。輸出只列欄位與筆數，退出碼 2 代表失敗。

僅在離線比對確認、獲明確核准後，由操作者以 `node scripts/upgrade-stage-settings.mjs --id "$ID" --write` 寫入。單一交易移除已分表的副本、舊前綴與內嵌版本，保留原有效更新時間，依現有雙人賽分組補排名模式。混合有分組與無分組、缺父賽事或賽段名、仍有整場公開旗標時停止。提交前核對牌號、順序和完整牌列，重跑已轉換的資料不再更新。工具不處理舊整包文件或本機開發用 `events.json`。
