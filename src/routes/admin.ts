import { Hono } from "hono";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { AppEnv } from "../env";
import {
  students, guardians, users, inviteCodes, classMembers, classes,
  contactEntries, contactSigns, leaveRequests, auditLogs, conversations, messages,
} from "../db/schema";
import { imageUsage } from "./images";
import { requireLogin, requireHomeroom } from "../lib/session";
import { notifyUsers } from "../lib/notify";
import { clip, newCode, newId } from "../lib/util";
import { setConfig } from "../lib/config";

/** 導師後台：學生名單、綁定審核、科任邀請、整班匯出 */
export const admin = new Hono<AppEnv>();
admin.use("*", requireLogin, requireHomeroom);

const audit = (c: { get: (k: "db") => AppEnv["Variables"]["db"] }, userId: string, action: string, target?: string) =>
  c.get("db").insert(auditLogs).values({ userId, action, target });

/* ---------- 班級設定（升年級時改名、改學年度） ---------- */
admin.put("/class", async (c) => {
  const b = (await c.req.json()) as { className: string; schoolYear: number };
  const className = clip(b.className, 20);
  const schoolYear = Number(b.schoolYear);
  if (!className || !Number.isInteger(schoolYear) || schoolYear < 100 || schoolYear > 200) {
    return c.json({ error: "請填寫班級名稱與學年度" }, 400);
  }
  await c.get("db").update(classes).set({ name: className, schoolYear }).where(eq(classes.id, c.get("classId")));
  await setConfig(c.get("db"), { class_name: className, school_year: String(schoolYear) });
  await audit(c, c.get("user")!.id, "class.update", `${schoolYear} ${className}`);
  return c.json({ ok: true });
});

/* ---------- 圖片空間用量 ---------- */
admin.get("/usage", async (c) => c.json(await imageUsage(c.get("db"))));

/* ---------- 學生 ---------- */
admin.get("/students", async (c) => {
  const rows = await c.get("db")
    .select()
    .from(students)
    .where(eq(students.classId, c.get("classId")))
    .orderBy(asc(students.seatNo))
    .all();
  return c.json(rows);
});

/** 批次新增：[{ seatNo, name }]，每人自動產生綁定碼 */
admin.post("/students", async (c) => {
  const list = (await c.req.json()) as { seatNo: number; name: string }[];
  if (!Array.isArray(list) || list.length === 0 || list.length > 60) {
    return c.json({ error: "名單格式錯誤（1–60 人）" }, 400);
  }
  const rows = list.map((s) => ({
    id: newId("s_"),
    classId: c.get("classId"),
    seatNo: Number(s.seatNo),
    name: clip(s.name, 20),
    bindCode: newCode(8),
  }));
  if (rows.some((r) => !r.name || !Number.isInteger(r.seatNo))) {
    return c.json({ error: "座號或姓名有誤" }, 400);
  }
  await c.get("db").insert(students).values(rows).onConflictDoNothing();
  await audit(c, c.get("user")!.id, "students.import", `${rows.length}`);
  return c.json({ ok: true, count: rows.length });
});

/** 綁定碼外流時重新產生 */
admin.post("/students/:id/regen-code", async (c) => {
  const code = newCode(8);
  await c.get("db")
    .update(students)
    .set({ bindCode: code })
    .where(and(eq(students.id, c.req.param("id")), eq(students.classId, c.get("classId"))));
  await audit(c, c.get("user")!.id, "students.regen_code", c.req.param("id"));
  return c.json({ bindCode: code });
});

/* ---------- 家長綁定審核 ---------- */
admin.get("/guardians", async (c) => {
  const status = (c.req.query("status") ?? "pending") as "pending" | "approved" | "revoked";
  const rows = await c.get("db")
    .select({
      id: guardians.id,
      relation: guardians.relation,
      status: guardians.status,
      createdAt: guardians.createdAt,
      studentName: students.name,
      seatNo: students.seatNo,
      parentName: users.displayName,
      parentEmail: users.email,
      provider: users.provider,
    })
    .from(guardians)
    .innerJoin(students, eq(students.id, guardians.studentId))
    .innerJoin(users, eq(users.id, guardians.userId))
    .where(and(eq(guardians.status, status), eq(students.classId, c.get("classId"))))
    .orderBy(asc(students.seatNo))
    .all();
  return c.json(rows);
});

admin.post("/guardians/:id/:action{approve|revoke}", async (c) => {
  const { id, action } = c.req.param();
  const db = c.get("db");
  const g = await db
    .select({ userId: guardians.userId, classId: students.classId })
    .from(guardians)
    .innerJoin(students, eq(students.id, guardians.studentId))
    .where(eq(guardians.id, id))
    .get();
  if (!g || g.classId !== c.get("classId")) return c.json({ error: "找不到資料" }, 404);

  await db
    .update(guardians)
    .set({ status: action === "approve" ? "approved" : "revoked", reviewedAt: Math.floor(Date.now() / 1000) })
    .where(eq(guardians.id, id));
  await audit(c, c.get("user")!.id, `guardian.${action}`, id);

  if (action === "approve") {
    await notifyUsers(c.env, db, [g.userId], {
      title: "綁定已通過",
      body: `您已可查看 ${c.get("cfg").className} 的聯絡簿`,
      url: "/",
    });
  }
  return c.json({ ok: true });
});

/* ---------- 科任邀請碼（7 天有效、單次使用） ---------- */
admin.post("/invites", async (c) => {
  const { subject } = (await c.req.json()) as { subject: string };
  const s = clip(subject, 10);
  if (!s) return c.json({ error: "請填寫科目" }, 400);
  const code = newCode(10);
  await c.get("db").insert(inviteCodes).values({
    code,
    classId: c.get("classId"),
    role: "subject",
    subject: s,
    expiresAt: Math.floor(Date.now() / 1000) + 7 * 86400,
  });
  return c.json({ code, subject: s });
});

admin.get("/members", async (c) => {
  const rows = await c.get("db")
    .select({ userId: users.id, name: users.displayName, email: users.email, role: classMembers.role, subject: classMembers.subject })
    .from(classMembers)
    .innerJoin(users, eq(users.id, classMembers.userId))
    .where(eq(classMembers.classId, c.get("classId")))
    .all();
  return c.json(rows);
});

admin.delete("/members/:userId", async (c) => {
  await c.get("db")
    .delete(classMembers)
    .where(and(
      eq(classMembers.classId, c.get("classId")),
      eq(classMembers.userId, c.req.param("userId")),
      eq(classMembers.role, "subject"),
    ));
  await audit(c, c.get("user")!.id, "member.remove", c.req.param("userId"));
  return c.json({ ok: true });
});

/* ---------- 整班匯出（換年級、交接、併入學校系統用） ---------- */
admin.get("/export", async (c) => {
  const db = c.get("db");
  const cid = c.get("classId");
  const stu = await db.select().from(students).where(eq(students.classId, cid)).all();
  const sids = stu.map((s) => s.id);
  const data = {
    exportedAt: new Date().toISOString(),
    version: 1,
    class: await db.select().from(classes).where(eq(classes.id, cid)).get(),
    students: stu.map(({ bindCode, ...s }) => s), // 匯出不含綁定碼
    contactEntries: await db.select().from(contactEntries).where(eq(contactEntries.classId, cid)).all(),
    contactSigns: sids.length ? await db.select().from(contactSigns).where(inArray(contactSigns.studentId, sids)).all() : [],
    leaveRequests: sids.length ? await db.select().from(leaveRequests).where(inArray(leaveRequests.studentId, sids)).all() : [],
    conversations: await db.select().from(conversations).where(eq(conversations.classId, cid)).all(),
    messages: await db
      .select({ id: messages.id, conversationId: messages.conversationId, senderId: messages.senderId, body: messages.body, imageId: messages.imageId, createdAt: messages.createdAt })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(eq(conversations.classId, cid))
      .all(),
    note: "圖片因檔案較大未包含在匯出檔中",
  };
  await audit(c, c.get("user")!.id, "class.export");
  return c.json(data, 200, {
    "content-disposition": `attachment; filename="${cid}-export.json"`,
  });
});
