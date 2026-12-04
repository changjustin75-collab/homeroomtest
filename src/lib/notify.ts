import { inArray, eq } from "drizzle-orm";
import { buildPushPayload } from "@block65/webcrypto-web-push";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type * as schema from "../db/schema";
import { pushSubscriptions, userSettings, deferredNotifications } from "../db/schema";
import type { Env, PushJob } from "../env";
import type { AppConfig } from "./config";
import { inQuietHours, newId } from "./util";

type Db = DrizzleD1Database<typeof schema>;
export type Notice = { title: string; body: string; url?: string };

/**
 * 通知一群使用者：
 * - 正在勿擾時段 → 存入 deferred_notifications，時段結束由 Cron 補發
 * - 其他人 → 展開成「每個裝置一則」丟進 Queue，由 consumer 小批次加密送出
 */
export async function notifyUsers(env: Env, db: Db, userIds: string[], notice: Notice) {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return;

  const settings = await db
    .select()
    .from(userSettings)
    .where(inArray(userSettings.userId, ids))
    .all();
  const quiet = new Set(
    settings.filter((s) => inQuietHours(s.quietStart, s.quietEnd)).map((s) => s.userId),
  );

  const deferIds = ids.filter((id) => quiet.has(id));
  const sendIds = ids.filter((id) => !quiet.has(id));

  if (deferIds.length) {
    await db.insert(deferredNotifications).values(
      deferIds.map((userId) => ({ id: newId("dn_"), userId, ...notice })),
    );
  }
  if (sendIds.length) await enqueuePush(env, db, sendIds, notice);
}

/** 不檢查勿擾，直接排入推播佇列 */
export async function enqueuePush(env: Env, db: Db, userIds: string[], notice: Notice) {
  const subs = await db
    .select()
    .from(pushSubscriptions)
    .where(inArray(pushSubscriptions.userId, userIds))
    .all();

  const jobs = subs.map((s) => ({
    body: {
      subscriptionId: s.id,
      endpoint: s.endpoint,
      p256dh: s.p256dh,
      auth: s.auth,
      payload: notice,
    } satisfies PushJob,
  }));
  // sendBatch 一次最多 100 則
  for (let i = 0; i < jobs.length; i += 100) {
    await env.PUSH_QUEUE.sendBatch(jobs.slice(i, i + 100));
  }
}

/** Queue consumer：真正加密並送到 APNs / FCM / Mozilla */
export async function sendPushJob(cfg: AppConfig, db: Db, job: PushJob): Promise<"ok" | "gone" | "retry"> {
  const payload = await buildPushPayload(
    { data: job.payload, options: { ttl: 60 * 60 * 24, urgency: "normal" } },
    {
      endpoint: job.endpoint,
      expirationTime: null,
      keys: { p256dh: job.p256dh, auth: job.auth },
    },
    {
      // VAPID subject 需為 https: 或 mailto:；用網站網址即可
      subject: cfg.origin?.startsWith("https://") ? cfg.origin : "mailto:noreply@example.com",
      publicKey: cfg.vapidPublic,
      privateKey: cfg.vapidPrivate,
    },
  );
  const res = await fetch(job.endpoint, payload);
  if (res.status === 404 || res.status === 410) {
    // 訂閱已失效（使用者移除 App 或關閉通知）→ 刪掉
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, job.subscriptionId));
    return "gone";
  }
  if (res.status === 429 || res.status >= 500) return "retry";
  return "ok";
}
