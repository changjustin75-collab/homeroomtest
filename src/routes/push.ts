import { Hono } from "hono";
import { and, eq } from "drizzle-orm";
import type { AppEnv } from "../env";
import { pushSubscriptions } from "../db/schema";
import { requireLogin } from "../lib/session";
import { enqueuePush } from "../lib/notify";
import { clip, newId } from "../lib/util";

/** Web Push 訂閱管理 */
export const push = new Hono<AppEnv>();
push.use("*", requireLogin);

push.post("/subscribe", async (c) => {
  const user = c.get("user")!;
  const sub = (await c.req.json()) as { endpoint: string; keys: { p256dh: string; auth: string } };
  if (!sub?.endpoint?.startsWith("https://") || !sub.keys?.p256dh || !sub.keys?.auth) {
    return c.json({ error: "訂閱資料錯誤" }, 400);
  }
  await c.get("db")
    .insert(pushSubscriptions)
    .values({
      id: newId("ps_"),
      userId: user.id,
      endpoint: sub.endpoint,
      p256dh: sub.keys.p256dh,
      auth: sub.keys.auth,
      userAgent: clip(c.req.header("user-agent"), 200),
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId: user.id, p256dh: sub.keys.p256dh, auth: sub.keys.auth },
    });
  return c.json({ ok: true });
});

push.post("/unsubscribe", async (c) => {
  const { endpoint } = (await c.req.json()) as { endpoint: string };
  await c.get("db")
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, c.get("user")!.id)));
  return c.json({ ok: true });
});

/** 測試推播（不受勿擾限制） */
push.post("/test", async (c) => {
  await enqueuePush(c.env, c.get("db"), [c.get("user")!.id], {
    title: "測試通知",
    body: "看到這則訊息，代表推播設定成功 🎉",
    url: "/",
  });
  return c.json({ ok: true });
});
