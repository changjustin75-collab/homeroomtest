// 班級聯絡簿 — 前端（原生 JS，免建置）
const $ = (s, el = document) => el.querySelector(s);
const view = $("#view");
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** 跳脫後把網址轉成可點的連結（http/https/www.） */
function linkify(text) {
  return esc(text).replace(/(https?:\/\/|www\.)[^\s<]+/g, (m) => {
    // 去掉結尾常見標點（含全形）
    const trail = m.match(/[)）\]】」』.,，。;；:：!！?？、]+$/)?.[0] ?? "";
    const url = trail ? m.slice(0, -trail.length) : m;
    const href = url.startsWith("www.") ? "https://" + url : url;
    return `<a href="${href}" target="_blank" rel="noopener noreferrer">${url}</a>${trail}`;
  });
}

/** 圖片壓縮：長邊 1280px，優先 WebP（Safari 不支援時改 JPEG） */
async function compressImage(file, maxSide = 1280) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => null);
  let w, h, draw;
  if (bmp) {
    ({ width: w, height: h } = bmp);
    draw = (ctx, W, H) => ctx.drawImage(bmp, 0, 0, W, H);
  } else {
    const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = URL.createObjectURL(file); });
    w = img.naturalWidth; h = img.naturalHeight;
    draw = (ctx, W, H) => ctx.drawImage(img, 0, 0, W, H);
  }
  const k = Math.min(1, maxSide / Math.max(w, h));
  const W = Math.round(w * k), H = Math.round(h * k);
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);
  draw(ctx, W, H);
  const toBlob = (type, q) => new Promise((ok) => canvas.toBlob(ok, type, q));
  let blob = await toBlob("image/webp", 0.8);
  if (!blob || blob.type !== "image/webp") blob = await toBlob("image/jpeg", 0.8);
  for (let q = 0.7; blob.size > 1_400_000 && q >= 0.4; q -= 0.1) blob = await toBlob("image/jpeg", q);
  return blob;
}

async function uploadImage(file, query) {
  const blob = await compressImage(file);
  const res = await fetch("/api/images?" + query, { method: "POST", headers: { "content-type": blob.type }, body: blob, credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "上傳失敗");
  return data.id;
}

const imgUrl = (id) => `/api/images/${encodeURIComponent(id)}`;
const thumbs = (ids) => ids?.length
  ? `<div class="thumbs">${ids.map((id) => `<img src="${imgUrl(id)}" loading="lazy" alt="附圖" data-zoom="${id}" />`).join("")}</div>`
  : "";

/** 點圖放大 */
document.addEventListener("click", (e) => {
  const id = e.target?.dataset?.zoom;
  if (!id) return;
  const box = document.createElement("div");
  box.className = "lightbox";
  box.innerHTML = `<img src="${imgUrl(id)}" alt="附圖" />`;
  box.addEventListener("click", () => box.remove());
  document.body.append(box);
});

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
  if (isParent() || isTeacher()) tabs.push(["#/messages", "訊息" + (ME.unreadMessages ? ` <span class="dot">${ME.unreadMessages}</span>` : "")]);
  if (isParent() || ME.user.roles.homeroom) tabs.push(["#/leave", "請假"]);
  if (ME.user.roles.homeroom) tabs.push(["#/admin", "管理"]);
  tabs.push(["#/settings", "設定"]);
  const nav = $("#tabs");
  nav.innerHTML = tabs.map(([h, t]) => `<a href="${h}" data-h="${h}">${t}</a>`).join("");
  nav.hidden = false;
}

function route() {
  const h = location.hash || "#/";
  route.markTabs();
  clearInterval(route.poll);
  const mm = h.match(/^#\/messages\/([\w-]+)/);
  if (mm) return renderConversation(mm[1]);
  if (h.startsWith("#/messages")) return renderMessages();
  if (h.startsWith("#/leave")) return renderLeave();
  if (h.startsWith("#/admin")) return renderAdmin();
  if (h.startsWith("#/settings")) return renderSettings();
  const m = h.match(/^#\/contact\/(\d{4}-\d{2}-\d{2})/);
  return renderContact(m ? m[1] : twToday());
}

route.markTabs = () => {
  const h = location.hash || "#/";
  document.querySelectorAll("#tabs a").forEach((a) =>
    a.classList.toggle("on", h === a.dataset.h || (a.dataset.h !== "#/" && h.startsWith(a.dataset.h)) || (a.dataset.h === "#/" && h.startsWith("#/contact"))),
  );
};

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
          ${e.content ? `<p>${linkify(e.content)}</p>` : ""}
          ${thumbs(e.imageIds)}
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
      <label>內容（網址會自動變成連結）</label>
      <div class="tools">
        <div id="phrases" class="chips"></div>
        <div class="row">
          <select id="ctpl"><option value="">＋ 插入格式…</option>${TEMPLATES.map((t, i) => `<option value="${i}">${esc(t.name)}</option>`).join("")}</select>
          <button class="ghost small" id="cprev" style="flex:0 0 auto">⤵ 帶入前次內容</button>
        </div>
      </div>
      <textarea id="ctext" maxlength="1000" placeholder="今天要讓家長知道的事…（點上方快捷詞可直接加入一行）"></textarea>
      <label>附圖（最多 4 張，會自動壓縮）</label>
      <div id="cimgs" class="thumbs edit"></div>
      <p class="row" style="margin-top:8px">
        <label class="filebtn ghost">＋ 加入圖片<input id="cfile" type="file" accept="image/*" multiple hidden /></label>
        <button id="csave">儲存</button>
      </p>
      <p class="muted">每天 16:00 會自動推播通知家長。</p>
    </div>` : "";

  view.innerHTML = `
    ${installHint()}
    <div class="spread no-print">
      <button class="ghost small" onclick="location.hash='#/contact/${shift(date, -1)}'">‹ 前一天</button>
      <strong>${date}</strong>
      <button class="ghost small" onclick="location.hash='#/contact/${shift(date, 1)}'">後一天 ›</button>
    </div>
    ${isTeacher() ? `
    <div class="row no-print" style="margin-top:10px">
      <button class="ghost small" id="dcopy">📋 複製成文字</button>
      <button class="ghost small" id="dproj">🖥️ 大字顯示</button>
    </div>` : ""}
    <h2>聯絡事項</h2>
    ${entriesHtml}
    ${signHtml}
    ${editor}
    ${ME.user.roles.homeroom ? `<h2>簽閱狀況</h2><div id="signs"><p class="muted">載入中…</p></div>` : ""}
  `;

  $("#dcopy")?.addEventListener("click", async () => {
    if (!data.entries.length) return toast("這天還沒有聯絡事項");
    toast((await copyText(dayText(date, data.entries))) ? "已複製到剪貼簿" : "無法複製，請改用手動選取");
  });
  $("#dproj")?.addEventListener("click", () => openProjector(date));

  view.querySelectorAll("[data-del]").forEach((b) =>
    b.addEventListener("click", () => confirm("確定刪除這筆？") &&
      act(async () => { await api(`/contact/${b.dataset.del}`, { method: "DELETE" }); renderContact(date); }, "已刪除")));
  view.querySelectorAll("[data-sign]").forEach((b) =>
    b.addEventListener("click", () => act(async () => {
      const note = view.querySelector(`[data-note="${b.dataset.sign}"]`).value;
      await api("/contact/sign", { method: "POST", body: { studentId: b.dataset.sign, date, note } });
      renderContact(date);
    }, "已簽閱")));
  if (isTeacher()) {
    let imgIds = [];
    const drawImgs = () => {
      $("#cimgs").innerHTML = imgIds.map((id) => `<span class="thumb"><img src="${imgUrl(id)}" alt="附圖" /><button class="x" data-rm="${id}" title="移除">×</button></span>`).join("");
      $("#cimgs").querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => { imgIds = imgIds.filter((x) => x !== b.dataset.rm); drawImgs(); }));
    };
    // 帶入自己在這個科目已寫的內容
    const prefill = () => {
      const subj = ME.user.roles.homeroom ? ($("#csub").value.trim() || "班級事務") : ME.user.roles.subject;
      const mine = data.entries.find((e) => e.authorId === ME.user.id && e.subject === subj);
      $("#ctext").value = mine?.content ?? "";
      imgIds = mine ? [...mine.imageIds] : [];
      drawImgs();
    };
    $("#csub")?.addEventListener("change", prefill);
    prefill();

    const ta = $("#ctext");
    /** 在結尾加一行（游標移到行尾，方便接著輸入頁數等） */
    const appendLine = (text) => {
      const cur = ta.value.replace(/\s+$/, "");
      ta.value = cur ? `${cur}\n${text}` : text;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    };

    // 快捷詞（存在這台裝置，可自訂）
    let phrases = loadPhrases();
    let editingPhrases = false;
    const drawPhrases = () => {
      const box = $("#phrases");
      if (editingPhrases) {
        box.innerHTML = `
          <textarea id="pedit" rows="5" placeholder="一行一個快捷詞">${esc(phrases.join("\n"))}</textarea>
          <p class="row" style="margin-top:6px"><button class="small" id="psave">儲存快捷詞</button><button class="small ghost" id="preset">恢復預設</button></p>`;
        $("#psave").addEventListener("click", () => {
          phrases = $("#pedit").value.split("\n").map((x) => x.trim().slice(0, 30)).filter(Boolean).slice(0, 30);
          if (!phrases.length) phrases = [...DEFAULT_PHRASES];
          savePhrases(phrases); editingPhrases = false; drawPhrases(); toast("已儲存");
        });
        $("#preset").addEventListener("click", () => { phrases = [...DEFAULT_PHRASES]; savePhrases(phrases); editingPhrases = false; drawPhrases(); });
        return;
      }
      box.innerHTML = phrases.map((p, i) => `<button class="chip" data-p="${i}">${esc(p)}</button>`).join("") +
        `<button class="chip edit" id="pedit-btn" title="編輯快捷詞">✎</button>`;
      box.querySelectorAll("[data-p]").forEach((b) => b.addEventListener("click", () => appendLine(phrases[Number(b.dataset.p)])));
      $("#pedit-btn").addEventListener("click", () => { editingPhrases = true; drawPhrases(); });
    };
    drawPhrases();

    // 插入格式
    $("#ctpl").addEventListener("change", (e) => {
      const t = TEMPLATES[Number(e.target.value)];
      e.target.value = "";
      if (!t) return;
      const cur = ta.value.replace(/\s+$/, "");
      ta.value = cur ? `${cur}\n\n${t.text}` : t.text;
      ta.focus();
      toast(`已插入「${t.name}」格式`);
    });

    // 帶入前次內容（同一科目、這天之前最近一次）
    $("#cprev").addEventListener("click", () => act(async () => {
      const subj = ME.user.roles.homeroom ? ($("#csub").value.trim() || "班級事務") : ME.user.roles.subject;
      const prev = await api(`/contact/previous?before=${date}&subject=${encodeURIComponent(subj)}`);
      if (!prev) { toast(`「${subj}」在這天之前沒有紀錄`); return; }
      const cur = ta.value.replace(/\s+$/, "");
      ta.value = cur ? `${cur}\n${prev.content}` : prev.content;
      ta.focus();
      toast(`已帶入 ${dayLabel(prev.date)} 的內容`);
    }));
    $("#cfile").addEventListener("change", (ev) => act(async () => {
      const files = [...ev.target.files].slice(0, 4 - imgIds.length);
      if (ev.target.files.length > files.length) toast("最多 4 張");
      for (const f of files) {
        toast("壓縮上傳中…");
        imgIds.push(await uploadImage(f, "kind=contact"));
        drawImgs();
      }
      ev.target.value = "";
    }));
    $("#csave").addEventListener("click", () => act(async () => {
      await api("/contact", { method: "PUT", body: { date, subject: $("#csub")?.value, content: $("#ctext").value, imageIds: imgIds } });
      renderContact(date);
    }, "已儲存"));
  }

  if (ME.user.roles.homeroom) {
    const s = await api(`/contact/signs?date=${date}`);
    const done = s.rows.filter((r) => r.signedAt).length;
    $("#signs").innerHTML = `
      <p class="muted">已簽閱 ${done} / ${s.rows.length}</p>
      <table><tr><th>座號</th><th>姓名</th><th>狀態</th><th>家長回覆</th></tr>
      ${s.rows.map((r) => `<tr><td>${r.seatNo}</td><td>${esc(r.name)}</td>
        <td>${r.signedAt ? `<span class="badge">已簽</span>` : `<span class="badge warn">未簽</span>`}</td>
        <td>${linkify(r.note ?? "")}</td></tr>`).join("")}
      </table>`;
  }
}

/* ---------- 老師寫聯絡簿的輔助工具：快捷詞、格式、複製文字、大字顯示 ---------- */
const WEEK = "日一二三四五六";
const dayLabel = (d) => { const t = new Date(d + "T00:00:00Z"); return `${t.getUTCMonth() + 1}/${t.getUTCDate()}（${WEEK[t.getUTCDay()]}）`; };
const shiftDay = (d, n) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

const PHRASE_KEY = "homeroom-quickwords";
const DEFAULT_PHRASES = ["作業：", "考試：", "需繳交：", "需攜帶：", "回條請簽名繳回", "課本第　頁", "請家長協助：", "早點休息"];
function loadPhrases() {
  try {
    const v = JSON.parse(localStorage.getItem(PHRASE_KEY) || "null");
    if (Array.isArray(v) && v.length) return v.map((x) => String(x).slice(0, 30)).filter((x) => x.trim());
  } catch {}
  return [...DEFAULT_PHRASES];
}
function savePhrases(list) {
  try { localStorage.setItem(PHRASE_KEY, JSON.stringify(list)); } catch {}
}

/** 常用格式（帶入後再填寫） */
const TEMPLATES = [
  { name: "作業清單", text: "📌 作業\n・\n・\n・" },
  { name: "考試預告", text: "📝 考試預告\n科目與範圍：\n日期節次：\n複習建議：" },
  { name: "明日準備", text: "🎒 明天需要準備\n・\n・" },
  { name: "繳費／回條", text: "📄 繳交提醒\n項目：\n金額（若有）：\n期限：　月　日前" },
  { name: "活動說明", text: "🗓 活動說明\n名稱：\n時間地點：\n服裝與攜帶：\n家長配合事項：" },
  { name: "親師座談", text: "🤝 親師座談邀請\n時間：\n地點：\n討論事項：\n若無法出席，歡迎透過訊息與我聯絡。" },
];

/** 一天的聯絡簿轉成純文字（可貼到其他通訊軟體） */
function dayText(date, entries) {
  const blocks = entries.map((e) => {
    const lines = [`【${e.subject}】`];
    if (e.content) lines.push(e.content.trim());
    if (e.imageIds?.length) lines.push(`（含 ${e.imageIds.length} 張圖片，完整內容請登入班級網站）`);
    return lines.join("\n");
  });
  return `${ME.className}｜${dayLabel(date)} 聯絡事項\n\n${blocks.join("\n\n")}`;
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch { return false; }
}

/** 大字顯示：上課時投到螢幕，方便學生抄寫 */
async function openProjector(startDate) {
  let date = startDate;
  const box = document.createElement("div");
  box.className = "projector";
  box.innerHTML = `
    <div class="pj-bar">
      <button class="pj-btn" data-go="-1" title="前一天（←）">‹ 前一天</button>
      <span class="pj-date"></span>
      <button class="pj-btn" data-go="1" title="後一天（→）">後一天 ›</button>
      <span class="pj-gap"></span>
      <button class="pj-btn" data-size="-1" title="縮小字">字－</button>
      <button class="pj-btn" data-size="1" title="放大字">字＋</button>
      <button class="pj-btn" data-close title="離開（Esc）">離開</button>
    </div>
    <div class="pj-body"></div>`;
  document.body.append(box);
  box.requestFullscreen?.().catch(() => {});
  const body = box.querySelector(".pj-body");
  let scale = 1;

  const fit = () => {
    // 從大字開始縮，直到整頁放得下
    let size = Math.round(Math.min(window.innerWidth / 14, window.innerHeight / 9) * scale);
    body.style.fontSize = size + "px";
    while (size > 16 && body.scrollHeight > body.clientHeight) {
      size -= 2;
      body.style.fontSize = size + "px";
    }
  };

  const load = async () => {
    box.querySelector(".pj-date").textContent = dayLabel(date);
    body.innerHTML = `<p class="pj-empty">載入中…</p>`;
    const data = await api(`/contact?date=${date}`).catch(() => ({ entries: [] }));
    body.innerHTML = data.entries.length
      ? data.entries.map((e) => `
          <section>
            <h3>${esc(e.subject)}</h3>
            ${e.content ? `<p>${esc(e.content)}</p>` : ""}
            ${e.imageIds?.length ? `<div class="pj-imgs">${e.imageIds.map((id) => `<img src="${imgUrl(id)}" alt="附圖" />`).join("")}</div>` : ""}
          </section>`).join("")
      : `<p class="pj-empty">這天沒有聯絡事項</p>`;
    fit();
    body.querySelectorAll("img").forEach((i) => i.addEventListener("load", fit));
  };

  const close = () => {
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("resize", fit);
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    box.remove();
  };
  const onKey = (e) => {
    if (e.key === "Escape") close();
    if (e.key === "ArrowLeft") { date = shiftDay(date, -1); load(); }
    if (e.key === "ArrowRight") { date = shiftDay(date, 1); load(); }
  };
  box.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.close !== undefined) return close();
    if (b.dataset.go) { date = shiftDay(date, Number(b.dataset.go)); load(); }
    if (b.dataset.size) { scale = Math.max(0.5, Math.min(1.6, scale + Number(b.dataset.size) * 0.15)); fit(); }
  });
  document.addEventListener("keydown", onKey);
  window.addEventListener("resize", fit);
  await load();
}

/* ---------- 親師訊息 ---------- */
const fmtTime = (ms) => {
  const d = new Date(ms + 8 * 3600e3), today = twToday();
  const day = d.toISOString().slice(0, 10), hm = d.toISOString().slice(11, 16);
  return day === today ? hm : `${day.slice(5).replace("-", "/")} ${hm}`;
};

async function renderMessages() {
  view.innerHTML = `<p class="muted">載入中…</p>`;
  const [list, ct] = await Promise.all([api("/messages"), api("/messages/contacts")]);

  const starter = ct.role === "parent" ? `
    <div class="card">
      <h3>傳訊息給老師</h3>
      ${ct.kids.length > 1 ? `<label>關於</label><select id="mkid">${ct.kids.map((k) => `<option value="${k.studentId}">${esc(k.studentName)}</option>`).join("")}</select>` : `<input type="hidden" id="mkid" value="${ct.kids[0]?.studentId ?? ""}" />`}
      <label>老師</label>
      <select id="mwho">${ct.contacts.map((t) => `<option value="${t.userId}">${esc(t.label)}・${esc(t.name)}</option>`).join("")}</select>
      <p style="margin-top:8px"><button id="mgo">開始對話</button></p>
    </div>` : ct.role === "teacher" ? `
    <div class="card">
      <h3>聯絡家長</h3>
      <select id="mwho">${ct.contacts.map((g) => `<option value="${g.studentId}|${g.userId}">${g.seatNo} 號 ${esc(g.studentName)}・${esc(g.relation)}（${esc(g.name)}）</option>`).join("") || `<option value="">尚無已綁定的家長</option>`}</select>
      <p style="margin-top:8px"><button id="mgo" ${ct.contacts.length ? "" : "disabled"}>開始對話</button></p>
    </div>` : `<p class="muted">綁定通過後才能傳訊息。</p>`;

  view.innerHTML = `
    ${starter}
    <h2>對話</h2>
    ${list.length ? list.map((c) => `
      <a class="card conv" href="#/messages/${c.id}">
        <div class="spread">
          <strong>${esc(c.otherName)}</strong>
          <span class="muted">${c.lastMessageAt ? fmtTime(c.lastMessageAt) : ""}</span>
        </div>
        <div class="spread">
          <span class="muted">${c.seatNo ?? ""} 號 ${esc(c.studentName)}・${esc(c.lastPreview ?? "（尚無訊息）")}</span>
          ${c.unread ? `<span class="dot">新</span>` : ""}
        </div>
      </a>`).join("") : `<p class="muted">還沒有對話。</p>`}`;

  $("#mgo")?.addEventListener("click", () => act(async () => {
    const body = ct.role === "parent"
      ? { studentId: $("#mkid").value, otherUserId: $("#mwho").value }
      : { studentId: $("#mwho").value.split("|")[0], otherUserId: $("#mwho").value.split("|")[1] };
    const r = await api("/messages/start", { method: "POST", body });
    location.hash = `#/messages/${r.id}`;
  }));
}

async function renderConversation(id) {
  let data;
  try { data = await api(`/messages/${id}`); } catch (e) { view.innerHTML = `<p>${esc(e.message)}</p>`; return; }

  const bubble = (m) => `
    <div class="msg ${m.senderId === data.me ? "mine" : ""}">
      ${m.body ? `<div class="bubble">${linkify(m.body)}</div>` : ""}
      ${m.imageId ? thumbs([m.imageId]) : ""}
      <span class="time">${fmtTime(m.createdAt)}</span>
    </div>`;

  view.innerHTML = `
    <div class="spread">
      <button class="ghost small" onclick="location.hash='#/messages'">‹ 返回</button>
      <strong>${esc(data.otherName)}</strong>
      <span class="muted">${data.seatNo ?? ""} 號 ${esc(data.studentName)}</span>
    </div>
    ${data.otherQuiet ? `<div class="notice" style="margin-top:10px">老師目前在勿擾時段，訊息會在時段結束後通知老師。</div>` : ""}
    <div id="thread" class="thread">${data.messages.length >= 50 ? `<p style="text-align:center"><button class="small ghost" id="older">載入更早的訊息</button></p>` : ""}${data.messages.map(bubble).join("") || `<p class="muted" style="text-align:center">還沒有訊息，打聲招呼吧。</p>`}</div>
    ${data.canSend ? `
    <div class="composer">
      <label class="filebtn ghost small" title="傳送圖片">📷<input id="mfile" type="file" accept="image/*" hidden /></label>
      <textarea id="mtext" maxlength="1000" placeholder="輸入訊息…" rows="1"></textarea>
      <button id="msend">傳送</button>
    </div>
    <p class="muted" style="font-size:12px;margin-top:4px">訊息會保留紀錄、無法刪除，請留意用語。</p>` : `<p class="notice">此對話已停用（綁定已撤銷或老師已離開班級）。</p>`}`;

  const thread = $("#thread");
  window.scrollTo(0, document.body.scrollHeight);
  let last = data.messages.at(-1)?.createdAt ?? 0;
  let oldest = data.messages[0]?.createdAt ?? 0;

  $("#older")?.addEventListener("click", () => act(async () => {
    const r = await api(`/messages/${id}?before=${oldest}`);
    if (!r.messages.length) { $("#older").remove(); return; }
    oldest = r.messages[0].createdAt;
    $("#older").parentElement.insertAdjacentHTML("afterend", r.messages.map(bubble).join(""));
    if (r.messages.length < 50) $("#older").remove();
  }));

  const refresh = async () => {
    if (document.hidden || !location.hash.startsWith(`#/messages/${id}`)) return;
    const r = await api(`/messages/${id}`).catch(() => null);
    const fresh = r?.messages.filter((m) => m.createdAt > last) ?? [];
    if (fresh.length) {
      thread.querySelector(".muted")?.remove();
      thread.insertAdjacentHTML("beforeend", fresh.map(bubble).join(""));
      last = fresh.at(-1).createdAt;
      window.scrollTo(0, document.body.scrollHeight);
    }
  };
  route.poll = setInterval(refresh, 20000);

  const send = async (payload) => {
    const m = await api(`/messages/${id}`, { method: "POST", body: payload });
    thread.querySelector(".muted")?.remove();
    thread.insertAdjacentHTML("beforeend", bubble(m));
    last = m.createdAt;
    window.scrollTo(0, document.body.scrollHeight);
  };
  $("#msend")?.addEventListener("click", () => act(async () => {
    const text = $("#mtext").value.trim();
    if (!text) return;
    $("#msend").disabled = true;
    try { await send({ body: text }); $("#mtext").value = ""; } finally { $("#msend").disabled = false; }
  }));
  $("#mfile")?.addEventListener("change", (ev) => act(async () => {
    const f = ev.target.files[0];
    if (!f) return;
    toast("壓縮上傳中…");
    const imageId = await uploadImage(f, `kind=message&conv=${encodeURIComponent(id)}`);
    await send({ imageId });
    ev.target.value = "";
  }));
  // 讀完後更新分頁上的未讀數
  api("/me").then((m) => { ME.unreadMessages = m.unreadMessages; renderTabs(); route.markTabs(); }).catch(() => {});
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
      ${r.note ? `<p class="muted">${linkify(r.note)}</p>` : ""}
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

    <h2 class="no-print">圖片空間</h2>
    <div class="card no-print" id="usage"><p class="muted">計算中…</p></div>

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
  api("/admin/usage").then((u) => {
    const mb = (n) => (n / 1e6).toFixed(1);
    const pct = Math.round((u.bytes / u.limit) * 100);
    $("#usage").innerHTML = `<p>已使用 ${mb(u.bytes)} MB / ${mb(u.limit)} MB（${pct}%），共 ${u.count} 張</p>
      <div class="bar"><span style="width:${Math.min(pct, 100)}%"></span></div>`;
  }).catch(() => {});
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
