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
node scripts/upgrade-stage-settings.mjs --id "$ID" --dry-run --check-all-results
node scripts/upgrade-stage-settings.mjs --id "$ID" --file "$BEFORE" --out "$AFTER"
```

預設資料庫試跑使用唯讀交易。`--file` 只讀取 `valet-rows-1` 匯出檔，不連資料庫。有 `--out` 才另存新檔，拒絕覆蓋。請使用目前使用者家目錄下的 `$HOME/valet-backups`，傳入展開後的絕對路徑，不可經過符號連結。備份目錄與各層子目錄須由本人擁有且權限為 0700，檔案須由本人擁有且權限為 0600。輸出只列欄位與筆數，退出碼 2 代表失敗。

試跑、寫入及離線轉檔都先檢查指定賽事的 `bridge_results.document.status`。舊版 XLSX 匯入工具會另建賽事，故切換版本時請在資料庫命令加上 `--check-all-results`。此參數只將 `average` 的唯讀計數擴至整張成績表，不能搭配 `--file`。若命中，僅列 `bridge_results.document.status.average` 及筆數，退出碼 2，資料庫回滾且不產生轉換檔。須另外核准處理這些成績並重驗排名。

單一交易只處理指定賽事。賽段設定移除已分表的副本、舊前綴、內嵌版本和收分分工設定，依現有雙人賽分組補排名模式。混合分組、缺父賽事或賽段名、仍有整場公開旗標時停止。提交前核對牌號、順序和完整牌列，重跑已轉換的資料不再更新。

已確認的桌次若仍用舊分工核對成績，`bridge_assignments.confirmation.reviewVersion` 會列出待轉換筆數。新版依實際南北、東西座位核對，保留當時確認的成績與時間。試跑若列出待轉換筆數，請在切換版本時一併轉換，否則已確認的桌次會顯示為未確認。舊的 `input_pair` 欄位不再讀寫，無須刪欄。

若賽段仍有 `settings.updatedAt`，轉換時依該賽段的公開快照選擇時間。

- 當 `public` 快照的 `data_version` 等於賽段的 `public_version`，且快照缺少 `projection.publicVersion`，舊版會從賽段重建公開頁。此時將原本顯示的 `settings.updatedAt` 移入 `updated_at`，即使它較早。快照內容中的 `revision` 可能不同，不用來判定公開版本。
- 其餘情況保留兩者中較新的時間。修改公開開關會在同一交易更新 `updated_at` 和帶格式版號的快照，因此較新的公開時間會保留。缺快照或資料版本不符時也不調早時間。

### 切換順序

1. 停用所有舊版 XLSX 匯入指令，待執行中的匯入結束。暫停目標賽事編輯及收分，確認備份。交易快照看不到之後才提交的其他匯入。
2. 用本版腳本重新試跑，從原始匯出檔離線轉檔，比對公開索引時間到秒、排名頁最後更新、完賽快取、成績和原始牌序。
3. 離線結果確認且獲明確核准後，由操作者執行 `node scripts/upgrade-stage-settings.mjs --id "$ID" --write --check-all-results`。重跑上述資料庫試跑，確認全庫 `average` 與待轉換筆數都為零。
4. 再合併會觸發部署的版本。待版本切換完成並核對公開資料後恢復操作。後續匯入只用將合約 A 寫為 `cancelled` 的新版 CLI。
