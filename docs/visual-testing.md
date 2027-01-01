# 設計展示與視覺回歸

開發伺服器上的 `/design-preview` 使用固定示範資料與實際的 ScoreValue、PairScoreValue、SuitSymbol、CommentText 元件及牌桌共用樣式。頁面不讀寫資料庫。正式環境預設回傳 404，只有明確設定 `DESIGN_PREVIEW=1` 才開放。

## 分數格式

- `lib/score-format.ts` 負責顯示精度、正負號、缺值與單位，不改計分。資料使用 `-`，畫面顯示 `−`（U+2212）。純文字使用 `formatScore`。
- `components/score-value.tsx` 的 `ScoreValue` 顯示一般分數，`PairScoreValue` 處理 MP 百分率及 Butler/CrossIMP。傳入數值，避免先四捨五入或拼接單位。
- `unit` 可指定 %、IMP、MP、VP。缺值顯示「—」並省略單位。明細已有單位時可用 `showUnit={false}`。
- 預設保留兩位小數，緊湊格式縮小小數並加底線。雙人賽 Butler 單副分數只有整數省略小數，非整數保留兩位，例如 +12.70、−2.30。K 棒的最大分差顯示整數。

## 執行

1. `npm ci`
2. `npx playwright install chromium`
3. `npm run test:visual`

Playwright 在 `127.0.0.1` 的空閒連接埠啟動唯讀示範站。預設 4 個 workers 共用此站，每個測試各有獨立的瀏覽器環境及模擬回應。可用 `PLAYWRIGHT_WORKERS` 或 `npm run test:visual -- --workers=2` 調整。流程測試 `npm run test:knockout` 也使用 `.next-visual` 建置目錄，請分開執行。只用示範或模擬資料，截圖案例使用固定日期。

測試使用 Chromium 的 390 × 844 手機與 1440 × 1000 桌面視窗，未涵蓋 iPhone Safari 實機。五種主題各檢查橫向溢出、出牌鍵盤花色、整頁及「分數明細」彈窗。整頁截圖包含捲動範圍，高度可能超過視窗。字型樣式表在頁面啟用後才加入，截圖前須等兩份樣式表及 `document.fonts.ready`。

其他案例涵蓋首引輸入、賽段連結與逐副導覽、字型載入及分數對齊。賽事清單與登入身分一起更新。即使清單先回來，也須維持「載入賽事中…」。查詢完成後訪客只看公開賽事，裁判還能看到封存賽事和「建立賽事」。

## 檢閱與更新基準

Windows 使用 `tests/visual/baselines/{projectName}/`。其他平台依 `process.platform` 分開存放，例如 Linux 使用 `tests/visual/baselines/linux/{projectName}/`。各平台下的 `mobile` 與 `desktop` 分別比對。即使 Chromium 版本相同，字型替代、字形邊緣與行高也可能不同。

Windows 原圖由 `d872361` 建立，早於 Butler 小數、數字字型和負號的改版，須在 Windows 重新檢閱。Linux 首批整頁基準取自 `646dcc1` 的示範頁。分數明細是另一組截圖，需要在同平台開啟彈窗後另行核對。

1. 固定作業系統、鎖定檔中的 Playwright 版本、對應的 Chromium 和字型。先檢查 `test-results/` 的預期圖、實際圖與差異圖，依[設計規則](design-rules.md)核對。新共用元件與缺值案例也要加入展示頁。
2. 整頁比對失敗時，後面的彈窗比對還沒執行。新平台首次執行若缺少基準，Playwright 會寫出圖片並回報失敗。逐張檢閱整頁與彈窗，確認沒有重疊、截斷或錯誤字型。
3. 只在確認設計變更後，於對應平台執行 `npm run test:visual:update -- design.spec.ts`。檢閱圖片變更，再用 `npm run test:visual` 驗證。不要用 Linux 的輸出覆寫 Windows 基準。
