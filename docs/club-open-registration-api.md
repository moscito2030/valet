# 自由報名與配對區 API

使用規則見[俱樂部報名與截止](design-rules.md#俱樂部報名與截止)。建立賽段的路徑使用賽事 ID，其他路徑使用賽段 ID。所有寫入用同源 JSON 請求。每次報名異動產生一個 UUID 作為 `requestId`，重試用原值。連結格式為 `/club?event=<id>#<token>`，前端從片段取碼，以 `Authorization: Bearer <token>` 呼叫選手 API。憑證不能放入查詢參數或紀錄。

## 裁判

建立賽段時，在 `POST /api/competitions/[id]/stages` 的 `stage` 物件加 `clubOpenRegistrationMaxPairs`（整數 1–80），名單留空，不填位子數或賽程。回應含 `id`、`publicToken`、`path`、`issueVersion`。公開碼只在簽發成功的回應提供一次。

`GET /api/admin/club/[id]` 限裁判。以 `?v=<revision>` 輪詢，未變更回 `{ unchanged: true }`。完整回應如下。

```ts
{
  revision: number
  registrationClosed: boolean  // 包含第一圈已配對
  firstRoundPaired: boolean
  openRegistration: null | {
    maxPairs: number
    occupiedPairs: number
    issueVersion: number
    members: { id: string, name: string, hasPhone: boolean, version: number, wantedMemberId?: string }[]
  }
}
```

`POST /api/admin/club/[id]` 帶 `action`、`revision`、`requestId` 及下表欄位。前五項也可用 `PATCH /api/events/[id]`，另加 `reason`。PATCH 與一般後台讀取均省略配對區，請從裁判專用 GET 取得名單。

| action | 其他欄位 | 用途 |
| --- | --- | --- |
| `club-registration` | `registrationClosed` 布林值 | 截止或重新開放，同樣適用位子 QR |
| `registration-limit` | `maxPairs` | 調整上限 |
| `desk-add` | `name` | 代加無手機單人 |
| `desk-remove` | `memberId` | 移出未配對單人 |
| `revoke-pair` | `pair` 填搭檔 ID | 撤銷自由報名搭檔卡與關聯成員連結 |
| `issue-registration` | 首次啟用傳 `maxPairs`，重發時省略 | 取得 `publicToken`、`path` 及 `issueVersion` |
| `desk-pair` | `memberIds: [id1, id2]` | 直接配成一對，取得 `participantId`、`pairToken` 與 `path` |
| `register-pair` | `names: [name1, name2]` | 代填整對，回傳欄位同直接配對 |
| `issue` | `pair` 填搭檔 ID | 沿用收分卡重發，取得新 `path`，所有舊連結失效 |

## 選手

入口為 `/api/club/[id]/registration`。初次掃公開 QR 或重掃時，帶公開碼與同源 cookie，送 `POST`、`{ "action": "resume" }`。這是唯讀操作，不帶 `requestId`。有身分時取回該手機的 `memberToken` 或 `pairToken`，額滿或截止也能恢復。未命中時，依 `status` 顯示報名、額滿或截止。若公開碼已重發，舊碼回 403。

報名成功後，伺服器設定 `valet_club_reg_<base64url(UTF-8 賽段 ID)>`，限該賽段的報名 API，HttpOnly、SameSite=Lax、HTTPS 使用 Secure，效期 30 天。後續請用取回的個人碼或搭檔碼驗證，前端無需讀取 cookie。直接開個人或搭檔連結時，可用該碼送 GET。

| POST action | 驗證 | 其他欄位與結果 |
| --- | --- | --- |
| `register-single` | 公開碼 | `name`，首次送出回 `memberToken` |
| `register-pair` | 公開碼 | `names: [name1, name2]`，首次送出回 `pairToken` |
| `pick` | 未配對個人碼 | `wantedMemberId`，接受與改選相同。互選成功的後寫者另取得 `pairToken` |
| `cancel-pick` | 未配對個人碼 | 取消選擇或清除通知 |
| `rename-single` | 未配對個人碼 | `name` |
| `withdraw-single` | 未配對個人碼 | 退出配對區 |
| `rename-pair` | 已配對個人碼或搭檔碼 | `names: [name1, name2]` |
| `withdraw-pair` | 已配對個人碼或搭檔碼 | 整對退出，原卡與兩人的連結失效 |

上表操作均帶 `requestId`。未配對個人碼操作可帶目前的 `version: member.version` 防止舊畫面覆寫。退出成功回 `{ status: 'withdrawn' }` 並清除當前身分的 cookie。其他操作回最新狀態。若報名重送時已有身分，使用 `resume` 復原原碼。伺服器不會從重複的 `requestId` 重建憑證。

### 輪詢與收分

每 3–5 秒以 `GET ?v=<上次回應的 v>` 輪詢，首次省略 v。驗證身分後，未變更回 `{ unchanged: true }`。GET 只回狀態。完整型別見 [PlayerRegistration](../lib/read-models/club-registration.ts)。

| 欄位 | 內容 |
| --- | --- |
| 共用 | `stageName`、`v`、`registrationClosed`、`maxPairs`、`occupiedPairs`、`status` |
| `status: 'open' / 'full' / 'closed'` | 未報名。截止優先於額滿 |
| `status: 'desk'` | `member: { id, name, version, wantedMemberId?, lastNotice? }`、`members: [{ id, name, wantsMe }]`。名單含自己，其他人只顯示是否選我 |
| `status: 'pair'` | `participantId`、`pairName`。直接用原個人碼或搭檔碼在 `GET/POST /api/club/[id]` 收分，分享連結沿用上述片段格式 |

`lastNotice: 'partner_matched'` 顯示「對方已配對」。收到 409 時重讀最新狀態，常見 `code` 有 `registration-closed`、`registration-full`、`member-version` 和 `stage-revision`。連結失效回 403。位子 QR 仍用原收分卡 API，手動截止時 `registration.registrationClosed` 為 true。
