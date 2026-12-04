// 班級聯絡簿 — 前端（原生 JS，免建置）
const $ = (s, el = document) => el.querySelector(s);
const view = $("#view");
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const twToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const LEAVE_TYPE = { sick: "病假", personal: "事假", official: "公假", other: "其他" };
const LEAVE_STATUS = { pending: "待審核", approved: "已核准", rejected: "未核准", cancelled: "已撤回" };

let ME = null;
let STATUS = null;

/* ---------- API ---------- */
async function api(path, opts = {}) {
  const res = await fetch("/api" + path, {
    method: opts.method || "GET",
    headers: opts.body ? { "content-type": "application/json" } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `錯誤 ${res.status}`);
  return data;
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), 2500);
}

async function act(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg); } catch (e) { toast(e.message); }
}

/* ---------- 啟動 ---------- */
async function boot() {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
  STATUS = await api("/setup/status");
  if (!STATUS.configured) return renderSetup();
  try {
    ME = await api("/me");
  } catch {
    return renderLogin();
  }
  $("#title").textContent = ME.className + " 聯絡簿";
  $("#who").textContent = ME.user.displayName + roleLabel();
  renderTabs();
  window.addEventListener("hashchange", route);
  route();
}

const isTeacher = () => ME.user.roles.homeroom || !!ME.user.roles.subject;
const isParent = () => ME.user.roles.parentOf.length > 0;
function roleLabel() {
  const r = ME.user.roles;
  if (r.homeroom) return "（導師）";
  if (r.subject) return `（${r.subject}）`;
  if (r.parentOf.length) return "（家長）";
  return "";
}

function renderTabs() {
  const tabs = [["#/", "聯絡簿"]];
  if (isParent() || ME.user.roles.homeroom) tabs.push(["#/leave", "請假"]);
  if (ME.user.roles.homeroom) tabs.push(["#/admin", "管理"]);
  tabs.push(["#/settings", "設定"]);
  const nav = $("#tabs");
  nav.innerHTML = tabs.map(([h, t]) => `<a href="${h}" data-h="${h}">${t}</a>`).join("");
  nav.hidden = false;
}

function route() {
  const h = location.hash || "#/";
  document.querySelectorAll("#tabs a").forEach((a) =>
    a.classList.toggle("on", h === a.dataset.h || (a.dataset.h !== "#/" && h.startsWith(a.dataset.h)) || (a.dataset.h === "#/" && h.startsWith("#/contact"))),
  );
  if (h.startsWith("#/leave")) return renderLeave();
  if (h.startsWith("#/admin")) return renderAdmin();
  if (h.startsWith("#/settings")) return renderSettings();
  const m = h.match(/^#\/contact\/(\d{4}-\d{2}-\d{2})/);
  return renderContact(m ? m[1] : twToday());
}

/* ---------- 登入 ---------- */
function loginButtons() {
  const p = STATUS.providers;
  return [
    p.google ? `<button onclick="location.href='/api/auth/google'">使用 Google 帳號登入</button>` : "",
    p.line ? `<button class="ghost" onclick="location.href='/api/auth/line'">使用 LINE 登入</button>` : "",
  ].join("");
}

function renderLogin() {
  $("#title").textContent = STATUS.className + " 聯絡簿";
  view.innerHTML = `
    <div class="login">
      ${STATUS.providers.google || STATUS.providers.line
        ? `<p class="muted">請選擇登入方式</p>${loginButtons()}`
        : `<p>登入功能尚未設定完成，請稍後再試或洽導師。</p>`}
      <p class="muted">本系統僅供班級親師聯絡使用。登入即表示同意依班級說明書蒐集必要資料。</p>
    </div>`;
}

/* ---------- 首次設定精靈（只有部署者會看到） ---------- */
function renderSetup() {
  const s = STATUS;
  const copyBox = (v) => `<div class="row"><input readonly value="${esc(v)}" onclick="this.select()" /><button class="small ghost" style="flex:0 0 auto" onclick="navigator.clipboard.writeText('${esc(v)}').then(()=>toast('已複製'))">複製</button></div>`;
  const step1 = s.providers.google || s.providers.line
    ? `<div class="card"><h3>① 登入設定 ✅</h3><p class="muted">${s.providers.google ? "Google" : ""}${s.providers.google && s.providers.line ? "、" : ""}${s.providers.line ? "LINE" : ""} 登入已可使用。</p></div>`
    : `<div class="card">
        <h3>① 申請 Google 登入（約 5 分鐘）</h3>
        <ol style="line-height:1.8;padding-left:20px;margin:6px 0">
          <li>開啟 <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener">Google Cloud Console → 憑證</a>，建立專案</li>
          <li>先設定「OAuth 同意畫面」：使用者類型選「外部」，填應用程式名稱與你的 Email，<b>發布狀態改為「正式版」</b></li>
          <li>建立憑證 →「OAuth 用戶端 ID」→ 類型選「網頁應用程式」</li>
          <li>「已授權的重新導向 URI」貼上：${copyBox(s.redirectUris.google)}</li>
          <li>把產生的「用戶端 ID」與「用戶端密鑰」，填到 Cloudflare 後台 → Workers → 這個專案 → 設定 → 變數和密鑰，取代 <code>GOOGLE_CLIENT_ID</code>、<code>GOOGLE_CLIENT_SECRET</code> 的 <code>pending</code></li>
          <li>完成後重新整理本頁</li>
        </ol>
        <p class="muted">選用：LINE 登入的回呼網址為 ${esc(s.redirectUris.line)}，在後台新增 <code>LINE_CHANNEL_ID</code>、<code>LINE_CHANNEL_SECRET</code> 即可啟用。</p>
      </div>`;
  const step2 = s.user
    ? `<div class="card"><h3>② 登入 ✅</h3><p class="muted">${esc(s.user.displayName)} ${esc(s.user.email ?? "")}</p></div>`
    : `<div class="card"><h3>② 用你的帳號登入</h3>${s.providers.google || s.providers.line ? `<div class="login" style="margin-top:8px">${loginButtons()}</div>` : `<p class="muted">完成第 ① 步後才能登入。</p>`}</div>`;
  const step3 = s.user ? `
    <div class="card">
      <h3>③ 建立班級</h3>
      ${s.setupCodeSet ? "" : `<p class="notice">部署時沒有填 SETUP_CODE，請先到 Cloudflare 後台新增這個密鑰。</p>`}
      <label>設定密碼（部署時自訂的 SETUP_CODE）</label>
      <input id="sc" type="password" autocomplete="off" />
      <div class="row">
        <div><label>班級名稱</label><input id="sn" placeholder="例：七年一班" maxlength="20" /></div>
        <div><label>學年度</label><input id="sy" type="number" placeholder="例：115" value="${new Date().getFullYear() - 1911 - (new Date().getMonth() < 7 ? 1 : 0)}" /></div>
      </div>
      <p style="margin-top:12px"><button id="sbtn2">完成設定，成為導師</button></p>
    </div>` : `<div class="card"><h3>③ 建立班級</h3><p class="muted">登入後填寫。</p></div>`;

  $("#title").textContent = "首次設定";
  view.innerHTML = `<p class="muted">歡迎！這個網站剛部署完成，請依序完成以下步驟。</p>${step1}${step2}${step3}`;
  $("#sbtn2")?.addEventListener("click", () => act(async () => {
    await api("/setup", { method: "POST", body: { setupCode: $("#sc").value, className: $("#sn").value, schoolYear: Number($("#sy").value) } });
    location.href = "/#/admin";
    location.reload();
  }, "設定完成"));
}

/* ---------- 尚未綁定的家長 ---------- */
function bindForm() {
  const pending = ME.children.filter((c) => c.status === "pending");
  return `
    <div class="card">
      <h3>綁定學生</h3>
      ${pending.length ? `<p class="muted">已送出：${pending.map((c) => esc(c.studentName)).join("、")}，等待導師審核中。</p>` : ""}
      <label>綁定碼（紙本通知單上的 8 碼）</label>
      <input id="bcode" autocapitalize="characters" maxlength="10" placeholder="例：K7M3QX9P" />
      <label>與學生關係</label>
      <select id="brel"><option>母</option><option>父</option><option>祖父母</option><option>其他家長</option></select>
      <p style="margin-top:12px"><button id="bbtn">送出綁定申請</button></p>
      <p class="muted" style="margin-top:12px">老師請改到「設定」輸入科任邀請碼。</p>
    </div>`;
}
function wireBindForm() {
  $("#bbtn")?.addEventListener("click", () =>
    act(async () => {
      await api("/me/bind", { method: "POST", body: { code: $("#bcode").value, relation: $("#brel").value } });
      ME = await api("/me");
      route();
    }, "已送出，請等待導師審核"),
  );
}

/* ---------- 聯絡簿 ---------- */
async function renderContact(date) {
  if (!isTeacher() && !isParent()) {
    view.innerHTML = installHint() + bindForm();
    return wireBindForm();
  }
  view.innerHTML = `<p class="muted">載入中…</p>`;
  let data;
  try { data = await api(`/contact?date=${date}`); } catch (e) { view.innerHTML = `<p>${esc(e.message)}</p>`; return; }

  const shift = (d, n) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
  const entriesHtml = data.entries.length
    ? data.entries.map((e) => `
        <div class="card">
          <div class="spread"><h3>${esc(e.subject)}</h3><span class="muted">${esc(e.author)}</span></div>
          <p>${esc(e.content)}</p>
          ${e.authorId === ME.user.id || ME.user.roles.homeroom ? `<p style="margin-top:8px"><button class="small danger" data-del="${e.id}">刪除</button></p>` : ""}
        </div>`).join("")
    : `<p class="muted">這一天還沒有聯絡事項。</p>`;

  const signHtml = isParent()
    ? ME.children.filter((c) => c.status === "approved").map((c) => {
        const s = data.signs.find((x) => x.studentId === c.studentId);
        return `<div class="card">
          <div class="spread"><h3>${esc(c.studentName)} 簽閱</h3>${s ? `<span class="badge">已簽閱</span>` : `<span class="badge warn">未簽閱</span>`}</div>
          <label>回覆老師（選填，200 字內）</label>
          <input data-note="${c.studentId}" maxlength="200" value="${esc(s?.note ?? "")}" />
          <p style="margin-top:8px"><button class="small" data-sign="${c.studentId}">${s ? "更新簽閱" : "簽閱"}</button></p>
        </div>`;
      }).join("")
    : "";

  const editor = isTeacher() ? `
    <div class="card no-print">
      <h3>新增／更新我的聯絡事項</h3>
      ${ME.user.roles.homeroom ? `<label>科目</label><input id="csub" value="班級事務" maxlength="10" />` : `<p class="muted">科目：${esc(ME.user.roles.subject)}</p>`}
      <label>內容</label>
      <textarea id="ctext" maxlength="1000" placeholder="作業、考試、攜帶物品…"></textarea>
      <p style="margin-top:8px"><button id="csave">儲存</button></p>
      <p class="muted">每天 16:00 會自動推播通知家長。</p>
    </div>` : "";

  view.innerHTML = `
    ${installHint()}
    <div class="spread no-print">
      <button class="ghost small" onclick="location.hash='#/contact/${shift(date, -1)}'">‹ 前一天</button>
      <strong>${date}</strong>
      <button class="ghost small" onclick="location.hash='#/contact/${shift(date, 1)}'">後一天 ›</button>
    </div>
    <h2>聯絡事項</h2>
    ${entriesHtml}
    ${signHtml}
    ${editor}
    ${ME.user.roles.homeroom ? `<h2>簽閱狀況</h2><div id="signs"><p class="muted">載入中…</p></div>` : ""}
  `;

  view.querySelectorAll("[data-del]").forEach((b) =>
    b.addEventListener("click", () => confirm("確定刪除這筆？") &&
      act(async () => { await api(`/contact/${b.dataset.del}`, { method: "DELETE" }); renderContact(date); }, "已刪除")));
  view.querySelectorAll("[data-sign]").forEach((b) =>
    b.addEventListener("click", () => act(async () => {
      const note = view.querySelector(`[data-note="${b.dataset.sign}"]`).value;
      await api("/contact/sign", { method: "POST", body: { studentId: b.dataset.sign, date, note } });
      renderContact(date);
    }, "已簽閱")));
  $("#csave")?.addEventListener("click", () => act(async () => {
    await api("/contact", { method: "PUT", body: { date, subject: $("#csub")?.value, content: $("#ctext").value } });
    renderContact(date);
  }, "已儲存"));

  if (ME.user.roles.homeroom) {
    const s = await api(`/contact/signs?date=${date}`);
    const done = s.rows.filter((r) => r.signedAt).length;
    $("#signs").innerHTML = `
      <p class="muted">已簽閱 ${done} / ${s.rows.length}</p>
      <table><tr><th>座號</th><th>姓名</th><th>狀態</th><th>家長回覆</th></tr>
      ${s.rows.map((r) => `<tr><td>${r.seatNo}</td><td>${esc(r.name)}</td>
        <td>${r.signedAt ? `<span class="badge">已簽</span>` : `<span class="badge warn">未簽</span>`}</td>
        <td>${esc(r.note ?? "")}</td></tr>`).join("")}
      </table>`;
  }
}

/* ---------- 請假 ---------- */
async function renderLeave() {
  view.innerHTML = `<p class="muted">載入中…</p>`;
  const list = await api("/leave").catch((e) => (toast(e.message), []));
  const kids = ME.children.filter((c) => c.status === "approved");

  const form = isParent() ? `
    <div class="card">
      <h3>請假申請</h3>
      <label>學生</label>
      <select id="lstu">${kids.map((k) => `<option value="${k.studentId}">${esc(k.studentName)}</option>`).join("")}</select>
      <label>假別</label>
      <select id="ltype">${Object.entries(LEAVE_TYPE).map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</select>
      <div class="row">
        <div><label>開始日期</label><input type="date" id="lstart" value="${twToday()}" /></div>
        <div><label>結束日期</label><input type="date" id="lend" value="${twToday()}" /></div>
      </div>
      <label>節次（選填，例：1,2,3；空白表示整天）</label>
      <input id="lper" placeholder="整天" />
      <label>備註（100 字內）</label>
      <input id="lnote" maxlength="100" />
      <p class="muted">為保護隱私，備註請勿填寫病名或診斷內容。</p>
      <p style="margin-top:8px"><button id="lsend">送出</button></p>
    </div>` : "";

  const rows = list.map((r) => `
    <div class="card">
      <div class="spread">
        <h3>${r.seatNo} 號 ${esc(r.studentName)}・${LEAVE_TYPE[r.type]}</h3>
        <span class="badge ${r.status === "pending" ? "warn" : ""}">${LEAVE_STATUS[r.status]}</span>
      </div>
      <p>${r.startDate}${r.endDate !== r.startDate ? " ～ " + r.endDate : ""}${r.periods ? `（第 ${esc(r.periods)} 節）` : "（整天）"}</p>
      ${r.note ? `<p class="muted">${esc(r.note)}</p>` : ""}
      ${r.status === "pending" && ME.user.roles.homeroom ? `
        <p class="row" style="margin-top:8px">
          <button class="small" data-rev="${r.id}" data-d="approve">核准</button>
          <button class="small danger" data-rev="${r.id}" data-d="reject">不核准</button>
        </p>` : ""}
      ${r.status === "pending" && !ME.user.roles.homeroom ? `<p style="margin-top:8px"><button class="small ghost" data-cancel="${r.id}">撤回</button></p>` : ""}
    </div>`).join("");

  view.innerHTML = `${form}<h2>${ME.user.roles.homeroom ? "全班請假紀錄" : "我的請假紀錄"}</h2>${rows || `<p class="muted">目前沒有紀錄。</p>`}`;

  $("#lsend")?.addEventListener("click", () => act(async () => {
    await api("/leave", { method: "POST", body: {
      studentId: $("#lstu").value, type: $("#ltype").value,
      startDate: $("#lstart").value, endDate: $("#lend").value,
      periods: $("#lper").value.replace(/\s/g, ""), note: $("#lnote").value,
    } });
    renderLeave();
  }, "已送出"));
  view.querySelectorAll("[data-rev]").forEach((b) => b.addEventListener("click", () =>
    act(async () => { await api(`/leave/${b.dataset.rev}/${b.dataset.d}`, { method: "POST" }); renderLeave(); }, "已處理")));
  view.querySelectorAll("[data-cancel]").forEach((b) => b.addEventListener("click", () =>
    act(async () => { await api(`/leave/${b.dataset.cancel}/cancel`, { method: "POST" }); renderLeave(); }, "已撤回")));
}

/* ---------- 導師管理 ---------- */
async function renderAdmin() {
  if (!ME.user.roles.homeroom) { location.hash = "#/"; return; }
  view.innerHTML = `<p class="muted">載入中…</p>`;
  const [students, pending, members] = await Promise.all([
    api("/admin/students"), api("/admin/guardians?status=pending"), api("/admin/members"),
  ]);
  const approved = await api("/admin/guardians?status=approved");

  view.innerHTML = `
    <h2>班級設定</h2>
    <div class="card no-print">
      <div class="row">
        <div><label>班級名稱</label><input id="cn" value="${esc(ME.className)}" maxlength="20" /></div>
        <div><label>學年度</label><input id="cy" type="number" value="${ME.schoolYear ?? ""}" /></div>
      </div>
      <p class="muted">升年級時在這裡改名即可，學生與家長綁定都會保留。</p>
      <p style="margin-top:8px"><button id="cbtn" class="ghost">儲存</button></p>
    </div>

    <h2>家長綁定審核 ${pending.length ? `<span class="badge warn">${pending.length}</span>` : ""}</h2>
    ${pending.length ? pending.map((g) => `
      <div class="card spread">
        <div>${g.seatNo} 號 ${esc(g.studentName)} 的${esc(g.relation)}<br>
          <span class="muted">${esc(g.parentName)}・${g.provider === "google" ? esc(g.parentEmail ?? "") : "LINE 帳號"}</span></div>
        <div class="row" style="flex:0 0 auto">
          <button class="small" data-g="${g.id}" data-a="approve">通過</button>
          <button class="small danger" data-g="${g.id}" data-a="revoke">拒絕</button>
        </div>
      </div>`).join("") : `<p class="muted">沒有待審核的申請。</p>`}

    <h2>已綁定家長（${approved.length}）</h2>
    ${approved.length ? `<table><tr><th>學生</th><th>家長</th><th></th></tr>${approved.map((g) => `
      <tr><td>${g.seatNo} ${esc(g.studentName)}</td><td>${esc(g.relation)}・${esc(g.parentName)}</td>
      <td><button class="small danger" data-g="${g.id}" data-a="revoke">撤銷</button></td></tr>`).join("")}</table>` : `<p class="muted">尚無。</p>`}

    <h2>學生名單與綁定碼（${students.length}）</h2>
    <div class="card no-print">
      <label>批次新增：每行「座號 姓名」</label>
      <textarea id="simport" placeholder="1 王小明&#10;2 李小華"></textarea>
      <p class="row" style="margin-top:8px">
        <button id="sbtn">新增</button>
        <button class="ghost" onclick="window.print()">列印綁定碼通知單</button>
      </p>
    </div>
    ${students.map((s) => `
      <div class="slip card">
        <div class="spread">
          <div>${esc(ME.className)}　${s.seatNo} 號 ${esc(s.name)} 家長您好：<br>
            請用手機開啟 <b>${esc(location.origin)}</b> 登入後輸入綁定碼：<code>${s.bindCode}</code><br>
            <span class="muted">此碼僅供本生家長使用，請勿外流。</span></div>
          <button class="small ghost no-print" data-regen="${s.id}" style="flex:0 0 auto">重發碼</button>
        </div>
      </div>`).join("")}

    <h2 class="no-print">科任老師</h2>
    <div class="card no-print">
      ${members.filter((m) => m.role === "subject").map((m) => `
        <div class="spread" style="margin-bottom:6px"><span>${esc(m.subject)}・${esc(m.name)}</span>
        <button class="small danger" data-rm="${m.userId}">移除</button></div>`).join("") || `<p class="muted">尚無科任老師。</p>`}
      <label>產生邀請碼（7 天內有效、限用一次）</label>
      <div class="row"><input id="isub" placeholder="科目，例：數學" maxlength="10" /><button id="ibtn" style="flex:0 0 auto">產生</button></div>
      <p id="iout" style="margin-top:8px"></p>
    </div>

    <h2 class="no-print">資料備份</h2>
    <div class="card no-print">
      <p class="muted">匯出整班資料（JSON），換年級、交接或學期結束前請先備份。</p>
      <p style="margin-top:8px"><a href="/api/admin/export"><button class="ghost">下載匯出檔</button></a></p>
    </div>`;

  view.querySelectorAll("[data-g]").forEach((b) => b.addEventListener("click", () =>
    (b.dataset.a === "approve" || confirm("確定撤銷／拒絕這位家長？")) &&
    act(async () => { await api(`/admin/guardians/${b.dataset.g}/${b.dataset.a}`, { method: "POST" }); renderAdmin(); }, "已更新")));
  view.querySelectorAll("[data-regen]").forEach((b) => b.addEventListener("click", () =>
    confirm("重新產生後舊碼即失效，確定？") &&
    act(async () => { await api(`/admin/students/${b.dataset.regen}/regen-code`, { method: "POST" }); renderAdmin(); }, "已重發")));
  view.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () =>
    confirm("確定移除這位科任？") &&
    act(async () => { await api(`/admin/members/${b.dataset.rm}`, { method: "DELETE" }); renderAdmin(); }, "已移除")));
  $("#cbtn").addEventListener("click", () => act(async () => {
    await api("/admin/class", { method: "PUT", body: { className: $("#cn").value, schoolYear: Number($("#cy").value) } });
    location.reload();
  }, "已儲存"));
  $("#sbtn").addEventListener("click", () => act(async () => {
    const list = $("#simport").value.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
      const [seat, ...name] = l.split(/[\s,，、]+/);
      return { seatNo: Number(seat), name: name.join("") };
    });
    await api("/admin/students", { method: "POST", body: list });
    renderAdmin();
  }, "已新增"));
  $("#ibtn").addEventListener("click", () => act(async () => {
    const r = await api("/admin/invites", { method: "POST", body: { subject: $("#isub").value } });
    $("#iout").innerHTML = `${esc(r.subject)} 邀請碼：<code style="font-size:18px">${r.code}</code><br><span class="muted">請科任老師登入後到「設定」輸入。</span>`;
  }));
}

/* ---------- 設定 ---------- */
function installHint() {
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (standalone || !ios) return "";
  return `<div class="notice no-print">📱 iPhone 使用者：請點 Safari 下方「分享」→「加入主畫面」，從主畫面開啟後才能收到通知。</div>`;
}

async function renderSettings() {
  const s = ME.settings;
  const pushOk = "PushManager" in window && "serviceWorker" in navigator;
  const perm = pushOk ? Notification.permission : "unsupported";

  view.innerHTML = `
    ${installHint()}
    <h2>通知</h2>
    <div class="card">
      <p>狀態：${{ granted: "已開啟", denied: "已被封鎖（請到瀏覽器設定開啟）", default: "尚未開啟", unsupported: "此瀏覽器不支援" }[perm]}</p>
      <p class="row" style="margin-top:10px">
        <button id="pon" ${!pushOk || perm === "denied" ? "disabled" : ""}>開啟本裝置通知</button>
        <button id="ptest" class="ghost" ${perm !== "granted" ? "disabled" : ""}>傳送測試通知</button>
      </p>
    </div>

    <h2>勿擾時段</h2>
    <div class="card">
      <p class="muted">這段時間內的通知會先暫存，時段結束後合併補發。</p>
      <div class="row">
        <div><label>開始</label><input type="time" id="qs" value="${s.quietStart ?? ""}" /></div>
        <div><label>結束</label><input type="time" id="qe" value="${s.quietEnd ?? ""}" /></div>
      </div>
      <p class="row" style="margin-top:10px"><button id="qsave">儲存</button><button id="qclear" class="ghost">取消勿擾</button></p>
    </div>

    ${!isTeacher() ? `
    <h2>科任老師加入</h2>
    <div class="card">
      <label>邀請碼</label>
      <div class="row"><input id="jcode" maxlength="12" /><button id="jbtn" style="flex:0 0 auto">加入</button></div>
    </div>` : ""}

    ${isParent() ? `<h2>綁定其他子女</h2>${bindForm()}` : ""}

    <h2>帳號</h2>
    <div class="card spread">
      <span>${esc(ME.user.displayName)}${ME.user.email ? `<br><span class="muted">${esc(ME.user.email)}</span>` : ""}</span>
      <button id="logout" class="ghost" style="flex:0 0 auto">登出</button>
    </div>`;

  wireBindForm();
  $("#pon")?.addEventListener("click", () => act(enablePush, "通知已開啟").then(renderSettings));
  $("#ptest")?.addEventListener("click", () => act(() => api("/push/test", { method: "POST" }), "已送出，稍候幾秒"));
  $("#qsave").addEventListener("click", () => act(async () => {
    const quietStart = $("#qs").value || null, quietEnd = $("#qe").value || null;
    await api("/me/settings", { method: "PUT", body: { quietStart, quietEnd } });
    ME.settings = { quietStart, quietEnd };
  }, "已儲存"));
  $("#qclear").addEventListener("click", () => act(async () => {
    await api("/me/settings", { method: "PUT", body: { quietStart: null, quietEnd: null } });
    ME.settings = { quietStart: null, quietEnd: null };
    renderSettings();
  }, "已取消勿擾"));
  $("#jbtn")?.addEventListener("click", () => act(async () => {
    await api("/me/join", { method: "POST", body: { code: $("#jcode").value } });
    location.reload();
  }, "已加入"));
  $("#logout").addEventListener("click", async () => {
    const reg = await navigator.serviceWorker?.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) { await api("/push/unsubscribe", { method: "POST", body: { endpoint: sub.endpoint } }).catch(() => {}); await sub.unsubscribe(); }
    await api("/auth/logout", { method: "POST" });
    location.href = "/";
  });
}

function b64urlToBytes(s) {
  const b64 = (s + "===".slice((s.length + 3) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

async function enablePush() {
  const perm = await Notification.requestPermission(); // 必須由點按觸發（iOS 限制）
  if (perm !== "granted") throw new Error("未允許通知");
  const reg = await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ||
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(ME.vapidPublicKey) }));
  await api("/push/subscribe", { method: "POST", body: sub.toJSON() });
}

boot();
