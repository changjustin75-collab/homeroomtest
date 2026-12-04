import { and, eq, inArray, count } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type * as schema from "./db/schema";
import type { Env } from "./env";
import {
  contactEntries, guardians, students, deferredNotifications, userSettings,
} from "./db/schema";
import { enqueuePush, notifyUsers } from "./lib/notify";
import { inQuietHours, twDate } from "./lib/util";
import type { AppConfig } from "./lib/config";
import { cleanupOrphanImages } from "./routes/images";

type Db = DrizzleD1Database<typeof schema>;

/** 台灣 16:00：今日有聯絡簿 → 推播給所有已核准家長 */
export async function dailyContactDigest(env: Env, db: Db, cfg: AppConfig) {
  if (!cfg.classId) return;
  const date = twDate();
  const entries = await db
    .select({ subject: contactEntries.subject })
    .from(contactEntries)
    .where(and(eq(contactEntries.classId, cfg.classId), eq(contactEntries.date, date)))
    .all();
  if (entries.length === 0) return;

  const parents = await db
    .selectDistinct({ userId: guardians.userId })
    .from(guardians)
    .innerJoin(students, eq(students.id, guardians.studentId))
    .where(and(eq(students.classId, cfg.classId), eq(guardians.status, "approved")))
    .all();

  const subjects = [...new Set(entries.map((e) => e.subject))].join("、");
  await notifyUsers(env, db, parents.map((p) => p.userId), {
    title: `${cfg.className} 今日聯絡簿`,
    body: `${subjects}，請查看並簽閱`,
    url: `/#/contact/${date}`,
  });
}

/** 每 30 分鐘：勿擾時段已結束的人 → 合併成一則補發 */
export async function flushDeferred(env: Env, db: Db) {
  await cleanupOrphanImages(env);
  const pending = await db
    .select({ userId: deferredNotifications.userId, n: count() })
    .from(deferredNotifications)
    .groupBy(deferredNotifications.userId)
    .all();
  if (pending.length === 0) return;

  const ids = pending.map((p) => p.userId);
  const settings = await db.select().from(userSettings).where(inArray(userSettings.userId, ids)).all();
  const stillQuiet = new Set(
    settings.filter((s) => inQuietHours(s.quietStart, s.quietEnd)).map((s) => s.userId),
  );

  for (const p of pending) {
    if (stillQuiet.has(p.userId)) continue;
    const items = await db
      .select()
      .from(deferredNotifications)
      .where(eq(deferredNotifications.userId, p.userId))
      .all();
    const notice =
      items.length === 1
        ? { title: items[0].title, body: items[0].body, url: items[0].url ?? "/" }
        : { title: `勿擾期間有 ${items.length} 則通知`, body: items.map((i) => i.title).join("、"), url: "/" };
    await enqueuePush(env, db, [p.userId], notice);
    await db.delete(deferredNotifications).where(eq(deferredNotifications.userId, p.userId));
  }
}
