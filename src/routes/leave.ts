import { Hono } from "hono";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { AppEnv } from "../env";
import { leaveRequests, students, classMembers, auditLogs } from "../db/schema";
import { requireLogin } from "../lib/session";
import { notifyUsers } from "../lib/notify";
import { clip, isDate, newId } from "../lib/util";

const TYPES = ["sick", "personal", "official", "other"] as const;
const TYPE_LABEL: Record<(typeof TYPES)[number], string> = {
  sick: "病假", personal: "事假", official: "公假", other: "其他",
};

/** 請假：家長申請 → 導師審核 → 通知家長 */
export const leave = new Hono<AppEnv>();
leave.use("*", requireLogin);

leave.get("/", async (c) => {
  const user = c.get("user")!;
  const db = c.get("db");
  const base = db
    .select({
      id: leaveRequests.id,
      type: leaveRequests.type,
      startDate: leaveRequests.startDate,
      endDate: leaveRequests.endDate,
      periods: leaveRequests.periods,
      note: leaveRequests.note,
      status: leaveRequests.status,
      createdAt: leaveRequests.createdAt,
      studentId: students.id,
      studentName: students.name,
      seatNo: students.seatNo,
    })
    .from(leaveRequests)
    .innerJoin(students, eq(students.id, leaveRequests.studentId));

  if (user.roles.homeroom) {
    const status = c.req.query("status");
    const rows = await base
      .where(and(
        eq(students.classId, c.get("classId")),
        status ? eq(leaveRequests.status, status as "pending") : undefined,
      ))
      .orderBy(desc(leaveRequests.createdAt))
      .limit(100)
      .all();
    return c.json(rows);
  }
  if (user.roles.parentOf.length === 0) return c.json([]);
  const rows = await base
    .where(inArray(leaveRequests.studentId, user.roles.parentOf))
    .orderBy(desc(leaveRequests.createdAt))
    .limit(50)
    .all();
  return c.json(rows);
});

leave.post("/", async (c) => {
  const user = c.get("user")!;
  const b = (await c.req.json()) as {
    studentId: string; type: string; startDate: string; endDate: string; periods?: string; note?: string;
  };
  if (!user.roles.parentOf.includes(b.studentId)) return c.json({ error: "無權限" }, 403);
  if (!TYPES.includes(b.type as never)) return c.json({ error: "假別錯誤" }, 400);
  if (!isDate(b.startDate) || !isDate(b.endDate) || b.endDate < b.startDate) {
    return c.json({ error: "日期錯誤" }, 400);
  }
  const periods = b.periods && /^[0-9,]{1,30}$/.test(b.periods) ? b.periods : null;

  const db = c.get("db");
  const id = newId("lv_");
  await db.insert(leaveRequests).values({
    id,
    studentId: b.studentId,
    requestedBy: user.id,
    type: b.type as (typeof TYPES)[number],
    startDate: b.startDate,
    endDate: b.endDate,
    periods,
    note: clip(b.note, 100) || null,
  });

  const stu = await db.select().from(students).where(eq(students.id, b.studentId)).get();
  const homeroom = await db
    .select({ userId: classMembers.userId })
    .from(classMembers)
    .where(and(eq(classMembers.classId, c.get("classId")), eq(classMembers.role, "homeroom")))
    .all();
  await notifyUsers(c.env, db, homeroom.map((h) => h.userId), {
    title: "新的請假申請",
    body: `${stu?.seatNo} 號 ${stu?.name}：${TYPE_LABEL[b.type as "sick"]} ${b.startDate}${b.endDate !== b.startDate ? ` ～ ${b.endDate}` : ""}`,
    url: "/#/leave",
  });
  return c.json({ ok: true, id });
});

/** 導師審核 */
leave.post("/:id/:decision{approve|reject}", async (c) => {
  const user = c.get("user")!;
  if (!user.roles.homeroom) return c.json({ error: "僅限導師" }, 403);
  const { id, decision } = c.req.param();
  const db = c.get("db");
  const row = await db
    .select({ requestedBy: leaveRequests.requestedBy, classId: students.classId, status: leaveRequests.status, startDate: leaveRequests.startDate, name: students.name })
    .from(leaveRequests)
    .innerJoin(students, eq(students.id, leaveRequests.studentId))
    .where(eq(leaveRequests.id, id))
    .get();
  if (!row || row.classId !== c.get("classId")) return c.json({ error: "找不到資料" }, 404);
  if (row.status !== "pending") return c.json({ error: "此申請已處理" }, 409);

  await db
    .update(leaveRequests)
    .set({
      status: decision === "approve" ? "approved" : "rejected",
      reviewedBy: user.id,
      reviewedAt: Math.floor(Date.now() / 1000),
    })
    .where(eq(leaveRequests.id, id));
  await db.insert(auditLogs).values({ userId: user.id, action: `leave.${decision}`, target: id });

  await notifyUsers(c.env, db, [row.requestedBy], {
    title: decision === "approve" ? "請假已核准" : "請假未核准",
    body: `${row.name} ${row.startDate} 的請假${decision === "approve" ? "已核准" : "未核准，請與導師聯繫"}`,
    url: "/#/leave",
  });
  return c.json({ ok: true });
});

/** 家長撤回（僅限尚未審核） */
leave.post("/:id/cancel", async (c) => {
  const user = c.get("user")!;
  await c.get("db")
    .update(leaveRequests)
    .set({ status: "cancelled" })
    .where(and(
      eq(leaveRequests.id, c.req.param("id")),
      eq(leaveRequests.requestedBy, user.id),
      eq(leaveRequests.status, "pending"),
    ));
  return c.json({ ok: true });
});
