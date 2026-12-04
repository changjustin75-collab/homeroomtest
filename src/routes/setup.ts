import { Hono } from "hono";
import type { AppEnv } from "../env";
import { classes, classMembers, auditLogs } from "../db/schema";
import { setConfig } from "../lib/config";
import { providerReady } from "./auth";
import { clip, newCode } from "../lib/util";

/** 首次設定精靈：部署後第一位輸入正確「設定密碼」的人成為導師 */
export const setup = new Hono<AppEnv>();

setup.get("/status", (c) => {
  const origin = new URL(c.req.url).origin;
  const user = c.get("user");
  return c.json({
    configured: !!c.get("cfg").classId,
    className: c.get("cfg").className,
    setupCodeSet: !!c.env.SETUP_CODE?.trim(),
    providers: {
      google: providerReady(c.env, "google"),
      line: providerReady(c.env, "line"),
    },
    origin,
    redirectUris: {
      google: `${origin}/api/auth/google/callback`,
      line: `${origin}/api/auth/line/callback`,
    },
    user: user ? { displayName: user.displayName, email: user.email } : null,
  });
});

/** 固定時間比較，避免從回應時間猜出設定密碼 */
function safeEqual(a: string, b: string) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

setup.post("/", async (c) => {
  if (c.get("cfg").classId) return c.json({ error: "已完成設定" }, 409);
  const user = c.get("user");
  if (!user) return c.json({ error: "請先登入" }, 401);
  const expected = c.env.SETUP_CODE?.trim();
  if (!expected) return c.json({ error: "部署時沒有設定 SETUP_CODE，請到 Cloudflare 後台補上" }, 500);

  const b = (await c.req.json()) as { setupCode: string; className: string; schoolYear: number };
  if (!safeEqual(String(b.setupCode ?? "").trim(), expected)) {
    return c.json({ error: "設定密碼不正確" }, 403);
  }
  const className = clip(b.className, 20);
  const schoolYear = Number(b.schoolYear);
  if (!className || !Number.isInteger(schoolYear) || schoolYear < 100 || schoolYear > 200) {
    return c.json({ error: "請填寫班級名稱與學年度（例：115）" }, 400);
  }

  const db = c.get("db");
  const classId = `c-${schoolYear}-${newCode(6).toLowerCase()}`;
  await db.insert(classes).values({ id: classId, name: className, schoolYear });
  await db.insert(classMembers).values({ classId, userId: user.id, role: "homeroom" });
  await setConfig(db, {
    class_id: classId,
    class_name: className,
    school_year: String(schoolYear),
    origin: new URL(c.req.url).origin,
  });
  await db.insert(auditLogs).values({ userId: user.id, action: "setup.complete", target: classId });
  return c.json({ ok: true });
});
