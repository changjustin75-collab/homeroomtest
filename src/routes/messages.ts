import { Hono } from "hono";
import { and, asc, desc, eq, inArray, lt, or } from "drizzle-orm";
import type { AppEnv, CurrentUser } from "../env";
import {
  conversations, messages, students, users, guardians, classMembers, userSettings, images,
} from "../db/schema";
import { requireLogin, isTeacher } from "../lib/session";
import { notifyUsers } from "../lib/notify";
import { clip, inQuietHours, newId } from "../lib/util";

/**
 * 親師一對一訊息（非同步）
 * - 一個對話 = 一位學生 × 一位家長 × 一位老師
 * - 不顯示「已讀」給對方，減少回覆壓力；只計算自己的未讀數
 * - 訊息不能刪除，保留完整紀錄
 * - 通知遵守對方的勿擾時段
 */
export const messagesRoute = new Hono<AppEnv>();
messagesRoute.use("*", requireLogin);

type Conv = typeof conversations.$inferSelect;

/** 目前仍有效的參與者？（家長被撤銷、科任被移除後就不能再傳） */
function canParticipate(user: CurrentUser, conv: Conv) {
  if (conv.parentId === user.id) return user.roles.parentOf.includes(conv.studentId);
  if (conv.teacherId === user.id) return isTeacher(user);
  return false;
}

/** 老師端：對方家長是否仍是已核准的綁定 */
async function parentStillApproved(db: AppEnv["Variables"]["db"], conv: Conv) {
  const g = await db
    .select({ id: guardians.id })
    .from(guardians)
    .where(and(eq(guardians.studentId, conv.studentId), eq(guardians.userId, conv.parentId), eq(guardians.status, "approved")))
    .get();
  return !!g;
}

async function canSend(db: AppEnv["Variables"]["db"], user: CurrentUser, conv: Conv) {
  if (!canParticipate(user, conv)) return false;
  return conv.teacherId === user.id ? parentStillApproved(db, conv) : true;
}

const isMember = (user: CurrentUser, conv: Conv) => conv.parentId === user.id || conv.teacherId === user.id;

/** 可以聯絡的對象：家長 → 班上老師；老師 → 已核准的家長 */
messagesRoute.get("/contacts", async (c) => {
  const user = c.get("user")!;
  const db = c.get("db");
  const classId = c.get("classId");

  if (isTeacher(user)) {
    const rows = await db
      .select({
        studentId: students.id,
        seatNo: students.seatNo,
        studentName: students.name,
        userId: users.id,
        name: users.displayName,
        relation: guardians.relation,
      })
      .from(guardians)
      .innerJoin(students, eq(students.id, guardians.studentId))
      .innerJoin(users, eq(users.id, guardians.userId))
      .where(and(eq(students.classId, classId), eq(guardians.status, "approved")))
      .orderBy(asc(students.seatNo))
      .all();
    return c.json({ role: "teacher", contacts: rows });
  }

  if (user.roles.parentOf.length === 0) return c.json({ role: "none", contacts: [] });
  const teachers = await db
    .select({ userId: users.id, name: users.displayName, role: classMembers.role, subject: classMembers.subject })
    .from(classMembers)
    .innerJoin(users, eq(users.id, classMembers.userId))
    .where(eq(classMembers.classId, classId))
    .all();
  const kids = await db
    .select({ studentId: students.id, studentName: students.name, seatNo: students.seatNo })
    .from(students)
    .where(inArray(students.id, user.roles.parentOf))
    .all();
  return c.json({
    role: "parent",
    contacts: teachers
      .sort((a, b) => (a.role === "homeroom" ? -1 : b.role === "homeroom" ? 1 : 0))
      .map((t) => ({ ...t, label: t.role === "homeroom" ? "導師" : `${t.subject}老師` })),
    kids,
  });
});

/** 對話列表 */
messagesRoute.get("/", async (c) => {
  const user = c.get("user")!;
  const db = c.get("db");
  const rows = await db
    .select()
    .from(conversations)
    .where(and(
      eq(conversations.classId, c.get("classId")),
      or(eq(conversations.parentId, user.id), eq(conversations.teacherId, user.id)),
    ))
    .orderBy(desc(conversations.lastMessageAt))
    .all();
  // 家長只看得到目前仍綁定中的孩子的對話
  const visible = rows.filter((r) => r.parentId !== user.id || user.roles.parentOf.includes(r.studentId));
  rows.length = 0;
  rows.push(...visible);
  if (rows.length === 0) return c.json([]);

  const userIds = [...new Set(rows.flatMap((r) => [r.parentId, r.teacherId]))];
  const names = await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, userIds)).all();
  const stu = await db
    .select({ id: students.id, name: students.name, seatNo: students.seatNo })
    .from(students)
    .where(inArray(students.id, [...new Set(rows.map((r) => r.studentId))]))
    .all();
  const nameOf = (id: string) => names.find((n) => n.id === id)?.name ?? "";

  return c.json(
    rows.map((r) => {
      const amParent = r.parentId === user.id;
      const myRead = amParent ? r.parentLastRead : r.teacherLastRead;
      const s = stu.find((x) => x.id === r.studentId);
      return {
        id: r.id,
        otherName: nameOf(amParent ? r.teacherId : r.parentId),
        studentName: s?.name ?? "",
        seatNo: s?.seatNo ?? null,
        lastMessageAt: r.lastMessageAt,
        lastPreview: r.lastPreview,
        unread: !!r.lastMessageAt && r.lastSenderId !== user.id && r.lastMessageAt > myRead,
      };
    }),
  );
});

/** 開啟（或建立）對話 */
messagesRoute.post("/start", async (c) => {
  const user = c.get("user")!;
  const { studentId, otherUserId } = (await c.req.json()) as { studentId: string; otherUserId: string };
  const db = c.get("db");
  const classId = c.get("classId");

  let parentId: string, teacherId: string;
  if (isTeacher(user)) {
    // 老師 → 必須是該生已核准的家長
    const g = await db
      .select({ id: guardians.id })
      .from(guardians)
      .innerJoin(students, eq(students.id, guardians.studentId))
      .where(and(
        eq(guardians.studentId, studentId),
        eq(guardians.userId, otherUserId),
        eq(guardians.status, "approved"),
        eq(students.classId, classId),
      ))
      .get();
    if (!g) return c.json({ error: "找不到這位家長" }, 404);
    parentId = otherUserId;
    teacherId = user.id;
  } else {
    // 家長 → 必須是自己的孩子、對象是本班老師
    if (!user.roles.parentOf.includes(studentId)) return c.json({ error: "無權限" }, 403);
    const t = await db
      .select({ userId: classMembers.userId })
      .from(classMembers)
      .where(and(eq(classMembers.classId, classId), eq(classMembers.userId, otherUserId)))
      .get();
    if (!t) return c.json({ error: "找不到這位老師" }, 404);
    parentId = user.id;
    teacherId = otherUserId;
  }

  await db
    .insert(conversations)
    .values({ id: newId("cv_"), classId, studentId, parentId, teacherId })
    .onConflictDoNothing();
  const conv = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(
      eq(conversations.studentId, studentId),
      eq(conversations.parentId, parentId),
      eq(conversations.teacherId, teacherId),
    ))
    .get();
  return c.json({ id: conv!.id });
});

/** 讀取對話訊息（最新 50 則，可用 before 往前翻），同時標記已讀 */
messagesRoute.get("/:id", async (c) => {
  const user = c.get("user")!;
  const db = c.get("db");
  const conv = await db.select().from(conversations).where(eq(conversations.id, c.req.param("id"))).get();
  if (!conv || !isMember(user, conv)) return c.json({ error: "找不到對話" }, 404);
  // 家長綁定被撤銷（例如監護權因素）→ 完全不能再看
  if (conv.parentId === user.id && !canParticipate(user, conv)) return c.json({ error: "找不到對話" }, 404);

  const before = Number(c.req.query("before")) || 0;
  const rows = await db
    .select()
    .from(messages)
    .where(and(eq(messages.conversationId, conv.id), before ? lt(messages.createdAt, before) : undefined))
    .orderBy(desc(messages.createdAt))
    .limit(50)
    .all();

  const amParent = conv.parentId === user.id;
  const otherId = amParent ? conv.teacherId : conv.parentId;
  const people = await db
    .select({ id: users.id, name: users.displayName })
    .from(users)
    .where(inArray(users.id, [conv.parentId, conv.teacherId]))
    .all();
  const stu = await db.select({ name: students.name, seatNo: students.seatNo }).from(students).where(eq(students.id, conv.studentId)).get();
  const other = await db.select().from(userSettings).where(eq(userSettings.userId, otherId)).get();

  if (!before) {
    const nowMs = Date.now();
    await db
      .update(conversations)
      .set(amParent ? { parentLastRead: nowMs } : { teacherLastRead: nowMs })
      .where(eq(conversations.id, conv.id));
  }

  return c.json({
    id: conv.id,
    me: user.id,
    otherName: people.find((p) => p.id === otherId)?.name ?? "",
    studentName: stu?.name ?? "",
    seatNo: stu?.seatNo ?? null,
    // 對方是老師且正在勿擾時段 → 提醒家長老師稍後才會看到
    otherQuiet: amParent && inQuietHours(other?.quietStart, other?.quietEnd),
    canSend: await canSend(db, user, conv),
    messages: rows.reverse(),
  });
});

/** 傳送訊息 */
messagesRoute.post("/:id", async (c) => {
  const user = c.get("user")!;
  const db = c.get("db");
  const conv = await db.select().from(conversations).where(eq(conversations.id, c.req.param("id"))).get();
  if (!conv || !isMember(user, conv)) return c.json({ error: "找不到對話" }, 404);
  if (!(await canSend(db, user, conv))) return c.json({ error: "此對話已停用" }, 403);

  const b = (await c.req.json()) as { body?: string; imageId?: string };
  const body = clip(b.body, 1000);
  let imageId: string | null = null;
  if (b.imageId) {
    const img = await db
      .select({ id: images.id })
      .from(images)
      .where(and(eq(images.id, b.imageId), eq(images.kind, "message"), eq(images.refId, conv.id), eq(images.uploaderId, user.id)))
      .get();
    if (!img) return c.json({ error: "圖片無效" }, 400);
    imageId = img.id;
  }
  if (!body && !imageId) return c.json({ error: "訊息不可空白" }, 400);

  const nowMs = Date.now();
  const msg = { id: newId("m_"), conversationId: conv.id, senderId: user.id, body, imageId, createdAt: nowMs };
  await db.insert(messages).values(msg);
  const preview = body ? body.slice(0, 40) : "［圖片］";
  const amParent = conv.parentId === user.id;
  await db
    .update(conversations)
    .set({
      lastMessageAt: nowMs,
      lastSenderId: user.id,
      lastPreview: preview,
      ...(amParent ? { parentLastRead: nowMs } : { teacherLastRead: nowMs }),
    })
    .where(eq(conversations.id, conv.id));

  const stu = await db.select({ name: students.name }).from(students).where(eq(students.id, conv.studentId)).get();
  await notifyUsers(c.env, db, [amParent ? conv.teacherId : conv.parentId], {
    title: amParent ? `${user.displayName}（${stu?.name ?? ""}家長）` : `${user.displayName} 老師`,
    body: preview,
    url: `/#/messages/${conv.id}`,
  });
  return c.json(msg);
});

/** 未讀對話數（顯示在分頁上） */
export async function unreadCount(db: AppEnv["Variables"]["db"], classId: string, userId: string, parentOf: string[]) {
  const rows = await db
    .select({
      parentId: conversations.parentId,
      studentId: conversations.studentId,
      lastSenderId: conversations.lastSenderId,
      lastMessageAt: conversations.lastMessageAt,
      parentLastRead: conversations.parentLastRead,
      teacherLastRead: conversations.teacherLastRead,
    })
    .from(conversations)
    .where(and(eq(conversations.classId, classId), or(eq(conversations.parentId, userId), eq(conversations.teacherId, userId))))
    .all();
  return rows.filter((r) => {
    if (r.parentId === userId && !parentOf.includes(r.studentId)) return false;
    const myRead = r.parentId === userId ? r.parentLastRead : r.teacherLastRead;
    return !!r.lastMessageAt && r.lastSenderId !== userId && r.lastMessageAt > myRead;
  }).length;
}
