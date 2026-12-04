# 班級聯絡簿

導師自行架設的親師聯絡系統：電子聯絡簿、家長簽閱、線上請假、手機推播通知。

- **免費**：跑在 Cloudflare 免費方案，一個班的用量約只占免費額度的 3%
- **資料在自己手上**：每位老師各自部署，資料存在自己的 Cloudflare 帳號
- **免安裝 App**：家長用手機瀏覽器開啟，可「加入主畫面」當成 App 使用

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/changjustin75-collab/homeroom)

---

## 給老師：如何架設自己班的聯絡簿

### 你需要準備

- 一個 **GitHub 帳號**（免費，[註冊](https://github.com/signup)）
- 一個 **Cloudflare 帳號**（免費，[註冊](https://dash.cloudflare.com/sign-up)，建議開啟雙重驗證）
- 一個 **Google 帳號**（用來申請登入功能）

全程約 15 分鐘，不需要寫程式，也不需要在電腦安裝任何軟體。

### 步驟 1：按下部署按鈕

點上方的 **Deploy to Cloudflare** 按鈕，依畫面指示：

1. 登入 Cloudflare，連結你的 GitHub 帳號
2. 專案名稱可以保留 `homeroom`，或改成例如 `class-701`
3. 填寫 3 個欄位：

| 欄位 | 填什麼 |
|---|---|
| `SETUP_CODE` | 自訂一組設定密碼（例如 6 位數字），**自己記好、不要給家長** |
| `GOOGLE_CLIENT_ID` | 先填 `pending`（步驟 2 再改） |
| `GOOGLE_CLIENT_SECRET` | 先填 `pending` |

4. 按 **Deploy**。Cloudflare 會自動在你的 GitHub 建立一份專案、建立資料庫與推播佇列，並完成部署。

完成後會得到一個網址，例如 `https://homeroom.你的帳號.workers.dev`。

### 步驟 2：開啟網站，跟著設定精靈完成

用電腦開啟剛剛的網址，會看到「首次設定」頁面：

1. **申請 Google 登入**：頁面會列出步驟，並顯示你要貼到 Google 的網址（含「複製」按鈕）
2. 把 Google 給你的兩組值，填到 Cloudflare 後台：Workers & Pages → 你的專案 → 設定 → 變數和密鑰，取代 `pending`
3. 重新整理網頁 → 用 Google 登入
4. 輸入 `SETUP_CODE`、班級名稱、學年度 → 你就成為這個班的導師

### 步驟 3：開始使用

1. **管理** → 貼上學生名單（每行「座號 姓名」）
2. 按「列印綁定碼通知單」，連同 [家長同意書範本](docs/家長同意書範本.md) 一起發回家
3. 家長登入、輸入綁定碼 → 你在「管理」按「通過」
4. 產生**科任邀請碼**給科任老師
5. 到 **設定** 開啟通知，按「傳送測試通知」確認手機收得到

### 之後如何更新

原作者推出新版時：到**你自己的** GitHub 專案 → **Actions** → 「從原作者更新」→ **Run workflow**。約一分鐘後網站就會更新，資料不受影響。

---

## 功能

| 角色 | 可以做的事 |
|---|---|
| 導師 | 匯入學生、列印綁定碼、審核家長、邀請科任、寫聯絡簿、看全班簽閱、審核請假、班級改名、匯出整班資料 |
| 科任 | 用邀請碼加入，寫自己科目的聯絡事項 |
| 家長 | 輸入綁定碼（需導師通過）、看聯絡簿並簽閱、回覆老師、線上請假 |
| 所有人 | 手機推播通知、勿擾時段（期間通知暫存，結束後合併補發） |

自動排程：
- 週一至五 16:00：當天有聯絡簿就通知所有家長
- 每 30 分鐘：補發勿擾時段已結束的通知

## 個資保護

- **只存**：登入名稱與 Email、學生座號與姓名、聯絡簿與簽閱、請假假別與日期
- **不存**：身分證、生日、住址、電話、病名
- 每位學生一組綁定碼，家長需導師審核；導師可隨時撤銷
- 審核、撤銷、匯出等動作都留有紀錄
- 手機端不快取任何個人資料
- 學年結束：「管理」→ 下載匯出檔 → 刪除 Cloudflare 上的資料庫

建議開學時發家長同意書，並告知學校。

## 常見問題

**Q：家長收不到通知？**
iPhone 必須先在 Safari「分享 →加入主畫面」，從主畫面開啟後到「設定」開啟通知。Android 用 Chrome 直接開啟即可。

**Q：想讓家長用 LINE 登入？**
到 [LINE Developers](https://developers.line.biz/) 建立 LINE Login channel，Callback URL 填首次設定頁顯示的網址。然後在 Cloudflare 後台新增 `LINE_CHANNEL_ID`、`LINE_CHANNEL_SECRET`。

**Q：升年級了怎麼辦？**
「管理」→「班級設定」改班級名稱與學年度，家長綁定都會保留。

**Q：忘記 SETUP_CODE？**
它只在首次設定時使用，設定完成後就用不到了。要改的話在 Cloudflare 後台修改即可。

---

## 給開發者

### 技術架構

Cloudflare Workers（Hono）+ D1（Drizzle ORM）+ Queues + Cron + Static Assets（PWA）+ Web Push

```
src/
  index.ts            進入點：API 路由、Cron、Queue consumer
  db/schema.ts        資料表定義
  lib/config.ts       自動產生金鑰、讀取班級設定（存在 D1）
  lib/session.ts      登入 cookie 與角色判斷
  lib/notify.ts       通知：勿擾判斷 → Queue → Web Push
  routes/setup.ts     首次設定精靈
  routes/             auth / me / admin / contact / leave / push
  jobs.ts             每日聯絡簿推播、勿擾補發
public/               前端（原生 JS，免建置）
migrations/           SQL migration
```

設計重點：`wrangler.jsonc` 不含任何個人資料或資源 ID；推播金鑰與 session 密鑰在第一次啟動時自動產生並存入 D1；班級資料由設定精靈寫入。所以同一份程式碼可以讓每位老師直接部署。

### 本機開發

```bash
npm install
cp .dev.vars.example .dev.vars    # SETUP_CODE 填任意值
npm run dev                       # http://localhost:8787
```

### 用指令部署（不用按鈕）

```bash
npx wrangler login
npx wrangler queues create homeroom-push
npx wrangler secret put SETUP_CODE
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npm run deploy                    # 會先自動套用資料表變更
```

### 修改資料表

修改 `src/db/schema.ts` → `npm run db:generate` → commit `migrations/`。部署時（`predeploy`）會自動套用。

**請保持向下相容**（只新增欄位或資料表，不刪除、不改名），因為其他老師會在不同時間更新。

**問題與回饋**
作者：張世杰(changjustin75@gmail.com)
