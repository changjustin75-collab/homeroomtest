import { Hono } from "hono";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "./db/schema";
import type { AppEnv, Env, PushJob } from "./env";
import { getConfig } from "./lib/config";
import { loadUser } from "./lib/session";
import { sendPushJob } from "./lib/notify";
import { auth } from "./routes/auth";
import { setup } from "./routes/setup";
import { me } from "./routes/me";
import { admin } from "./routes/admin";
import { contact } from "./routes/contact";
import { leave } from "./routes/leave";
import { push } from "./routes/push";
import { imagesRoute } from "./routes/images";
import { messagesRoute } from "./routes/messages";
import { dailyContactDigest, flushDeferred } from "./jobs";

const app = new Hono<AppEnv>().basePath("/api");

// 資料庫與設定（金鑰第一次啟動時自動產生）
app.use("*", async (c, next) => {
  const db = drizzle(c.env.DB, { schema });
  c.set("db", db);
  const cfg = await getConfig(db);
  c.set("cfg", cfg);
  if (cfg.classId) c.set("classId", cfg.classId);
  await next();
});

// 簡易 CSRF 防護：會改資料的請求必須來自本站
app.use("*", async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("origin");
    if (origin && origin !== new URL(c.req.url).origin) {
      return c.json({ error: "來源不符" }, 403);
    }
  }
  await next();
});

app.use("*", loadUser);

// 登入與首次設定不需要班級資料
app.route("/auth", auth);
app.route("/setup", setup);

// 其餘功能必須先完成首次設定
app.use("*", async (c, next) => {
  if (!c.get("cfg").classId) return c.json({ error: "尚未完成首次設定", setup: true }, 503);
  await next();
});

app.route("/me", me);
app.route("/admin", admin);
app.route("/contact", contact);
app.route("/leave", leave);
app.route("/push", push);
app.route("/images", imagesRoute);
app.route("/messages", messagesRoute);

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "系統忙碌中，請稍後再試" }, 500);
});

export default {
  fetch: app.fetch,

  /** Cron（UTC）："0 8 * * 1-5" = 台灣 16:00；"*\/30 * * * *" = 勿擾補發 */
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    const db = drizzle(env.DB, { schema });
    const cfg = await getConfig(db);
    if (!cfg.classId) return;
    if (event.cron === "0 8 * * 1-5") {
      ctx.waitUntil(dailyContactDigest(env, db, cfg));
    } else {
      ctx.waitUntil(flushDeferred(env, db));
    }
  },

  /** Queue consumer：每批最多 5 則，逐則加密送出 */
  async queue(batch: MessageBatch<PushJob>, env: Env) {
    const db = drizzle(env.DB, { schema });
    const cfg = await getConfig(db);
    for (const msg of batch.messages) {
      try {
        const r = await sendPushJob(cfg, db, msg.body);
        if (r === "retry") msg.retry({ delaySeconds: 60 });
        else msg.ack();
      } catch (e) {
        console.error("push failed", e);
        msg.retry({ delaySeconds: 60 });
      }
    }
  },
} satisfies ExportedHandler<Env, PushJob>;
