import { Hono } from "hono";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { AppEnv } from "../env";
import { students, guardians, inviteCodes, classMembers, userSettings } from "../db/schema";
import { requireLogin } from "../lib/session";
import { notifyUsers } from "../lib/notify";
import { clip, isHHMM, newId } from "../lib/util";
import { unreadCount } from "./messages";

/** 目前使用者、家長綁定、科任加入、個人設定 */
export const me = new Hono<AppEnv>();
me.use("*", requireLogin);

me.get("/", async (c) => {
  const user = c.get("user")!;
  const db = c.get("db");
  const myGuardians = await db
    .select({
      id: guardians.id,
      status: guardians.status,
      relation: guardians.relation,
      studentId: students.id,
      studentName: students.name,
      seatNo: students.seatNo,
    })
    .from(guardians)
    .innerJoin(students, eq(students.id, guardians.studentId))
    .where(eq(guardians.userId, user.id))
    .all();
  const settings = await db.select().from(userSettings).where(eq(userSettings.userId, user.id)).get();
  return c.json({
    user,
    className: c.get("cfg").className,
    schoolYear: c.get("cfg").schoolYear,
    children: myGuardians,
    settings: settings ?? { quietStart: null, quietEnd: null },
    vapidPublicKey: c.get("cfg").vapidPublic,
    unreadMessages: await unreadCount(db, c.get("classId"), user.id, user.roles.parentOf),
  });
});

/** 家長輸入綁定碼 → 待導師審核 */
me.post("/bind", async (c) => {
  const user = c.get("user")!;
  const { code, relation } = (await c.req.json()) as { code: string; relation: string };
  const db = c.get("db");
  const stu = await db
    .select()
    .from(students)
    .where(and(eq(students.bindCode, clip(code, 12).toUpperCase()), eq(students.classId, c.get("classId"))))
    .get();
  if (!stu) return c.json({ error: "綁定碼不正確" }, 400);

  await db
    .insert(guardians)
    .values({ id: newId("g_"), studentId: stu.id, userId: user.id, relation: clip(relation, 10) || "家長" })
    .onConflictDoNothing();

  // 通知導師有新的綁定申請
  const homeroom = await db
    .select({ userId: classMembers.userId })
    .from(classMembers)
    .where(and(eq(classMembers.classId, c.get("classId")), eq(classMembers.role, "homeroom")))
    .all();
  await notifyUsers(c.env, db, homeroom.map((h) => h.userId), {
    title: "新的家長綁定申請",
    body: `${stu.seatNo} 號 ${stu.name} 的${clip(relation, 10) || "家長"}申請綁定`,
    url: "/#/admin",
  });
  return c.json({ ok: true, status: "pending" });
});

/** 科任輸入邀請碼加入班級 */
me.post("/join", async (c) => {
  const user = c.get("user")!;
  const { code } = (await c.req.json()) as { code: string };
  const db = c.get("db");
  const nowSec = Math.floor(Date.now() / 1000);
  const inv = await db
    .select()
    .from(inviteCodes)
    .where(and(
      eq(inviteCodes.code, clip(code, 12).toUpperCase()),
      isNull(inviteCodes.usedBy),
      gt(inviteCodes.expiresAt, nowSec),
    ))
    .get();
  if (!inv) return c.json({ error: "邀請碼無效或已過期" }, 400);

  await db
    .insert(classMembers)
    .values({ classId: inv.classId, userId: user.id, role: "subject", subject: inv.subject })
    .onConflictDoNothing();
  await db.update(inviteCodes).set({ usedBy: user.id, usedAt: nowSec }).where(eq(inviteCodes.code, inv.code));
  return c.json({ ok: true, subject: inv.subject });
});

/** 勿擾時段 */
me.put("/settings", async (c) => {
  const { quietStart, quietEnd } = (await c.req.json()) as { quietStart: string | null; quietEnd: string | null };
  const valid = (quietStart === null && quietEnd === null) || (isHHMM(quietStart) && isHHMM(quietEnd));
  if (!valid) return c.json({ error: "時間格式應為 HH:MM" }, 400);
  await c.get("db")
    .insert(userSettings)
    .values({ userId: c.get("user")!.id, quietStart, quietEnd })
    .onConflictDoUpdate({ target: userSettings.userId, set: { quietStart, quietEnd } });
  return c.json({ ok: true });
});
