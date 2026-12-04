import { Hono } from "hono";
import { and, asc, desc, eq, inArray, lt } from "drizzle-orm";
import type { AppEnv } from "../env";
import { contactEntries, contactSigns, students, users } from "../db/schema";
import { requireLogin, isTeacher } from "../lib/session";
import { clip, isDate, newId, twDate } from "../lib/util";
import { attachContactImages, deleteContactImages } from "./images";

/** 聯絡簿：老師各自填寫自己的科目；家長閱讀並簽閱 */
export const contact = new Hono<AppEnv>();
contact.use("*", requireLogin);

/** 某日聯絡簿（老師或已核准的家長可看） */
contact.get("/", async (c) => {
  const user = c.get("user")!;
  if (!isTeacher(user) && user.roles.parentOf.length === 0) {
    return c.json({ error: "尚未通過綁定審核" }, 403);
  }
  const date = c.req.query("date") ?? twDate();
  if (!isDate(date)) return c.json({ error: "日期格式錯誤" }, 400);

  const db = c.get("db");
  const entries = await db
    .select({
      id: contactEntries.id,
      subject: contactEntries.subject,
      content: contactEntries.content,
      imageIds: contactEntries.imageIds,
      author: users.displayName,
      authorId: contactEntries.authorId,
      updatedAt: contactEntries.updatedAt,
    })
    .from(contactEntries)
    .innerJoin(users, eq(users.id, contactEntries.authorId))
    .where(and(eq(contactEntries.classId, c.get("classId")), eq(contactEntries.date, date)))
    .orderBy(asc(contactEntries.createdAt))
    .all();

  // 家長順便取得自己孩子的簽閱狀態
  const signs = user.roles.parentOf.length
    ? await db
        .select()
        .from(contactSigns)
        .where(and(inArray(contactSigns.studentId, user.roles.parentOf), eq(contactSigns.date, date)))
        .all()
    : [];
  return c.json({
    date,
    entries: entries.map((e) => ({ ...e, imageIds: e.imageIds ? e.imageIds.split(",") : [] })),
    signs,
  });
});

/** 老師新增 / 更新自己今天的一筆（同人同日同科只有一筆） */
contact.put("/", async (c) => {
  const user = c.get("user")!;
  if (!isTeacher(user)) return c.json({ error: "僅限老師" }, 403);
  const body = (await c.req.json()) as { date?: string; subject?: string; content: string; imageIds?: string[] };
  const date = body.date ?? twDate();
  if (!isDate(date)) return c.json({ error: "日期格式錯誤" }, 400);

  // 科任只能寫自己的科目；導師可自訂（預設「班級事務」）
  const subject = user.roles.homeroom ? clip(body.subject, 10) || "班級事務" : user.roles.subject!;
  const content = clip(body.content, 1000);
  const wantImages = Array.isArray(body.imageIds) ? body.imageIds.filter((x) => typeof x === "string").slice(0, 4) : [];
  if (!content && wantImages.length === 0) return c.json({ error: "內容不可空白" }, 400);

  const db = c.get("db");
  const existing = await db
    .select({ id: contactEntries.id })
    .from(contactEntries)
    .where(and(
      eq(contactEntries.classId, c.get("classId")),
      eq(contactEntries.date, date),
      eq(contactEntries.authorId, user.id),
      eq(contactEntries.subject, subject),
    ))
    .get();

  const entryId = existing?.id ?? newId("ce_");
  if (!existing) {
    await db.insert(contactEntries).values({
      id: entryId, classId: c.get("classId"), date, authorId: user.id, subject, content,
    });
  }
  // 附圖：只接受自己上傳的；這次沒保留的舊圖刪除
  const imageIds = await attachContactImages(c.env, user.id, entryId, wantImages);
  await deleteContactImages(c.env, entryId, imageIds);
  await db
    .update(contactEntries)
    .set({
      content,
      imageIds: imageIds.length ? imageIds.join(",") : null,
      ...(existing ? { updatedAt: Math.floor(Date.now() / 1000) } : {}),
    })
    .where(eq(contactEntries.id, entryId));
  return c.json({ ok: true, id: entryId, imageIds });
});

/** 帶入前次內容：自己在這個科目、指定日期之前最近一筆 */
contact.get("/previous", async (c) => {
  const user = c.get("user")!;
  if (!isTeacher(user)) return c.json({ error: "僅限老師" }, 403);
  const before = c.req.query("before") ?? twDate();
  if (!isDate(before)) return c.json({ error: "日期格式錯誤" }, 400);
  const subject = user.roles.homeroom ? clip(c.req.query("subject"), 10) || "班級事務" : user.roles.subject!;
  const row = await c.get("db")
    .select({ date: contactEntries.date, content: contactEntries.content })
    .from(contactEntries)
    .where(and(
      eq(contactEntries.classId, c.get("classId")),
      lt(contactEntries.date, before),
      eq(contactEntries.authorId, user.id),
      eq(contactEntries.subject, subject),
    ))
    .orderBy(desc(contactEntries.date))
    .limit(1)
    .get();
  return c.json(row ?? null);
});

contact.delete("/:id", async (c) => {
  const user = c.get("user")!;
  const db = c.get("db");
  const where = user.roles.homeroom
    ? and(eq(contactEntries.id, c.req.param("id")), eq(contactEntries.classId, c.get("classId")))
    : and(eq(contactEntries.id, c.req.param("id")), eq(contactEntries.authorId, user.id));
  const target = await db.select({ id: contactEntries.id }).from(contactEntries).where(where).get();
  if (!target) return c.json({ error: "找不到資料" }, 404);
  await deleteContactImages(c.env, target.id);
  await db.delete(contactEntries).where(eq(contactEntries.id, target.id));
  return c.json({ ok: true });
});

/** 家長簽閱 */
contact.post("/sign", async (c) => {
  const user = c.get("user")!;
  const { studentId, date, note } = (await c.req.json()) as { studentId: string; date: string; note?: string };
  if (!user.roles.parentOf.includes(studentId)) return c.json({ error: "無權限" }, 403);
  if (!isDate(date)) return c.json({ error: "日期格式錯誤" }, 400);
  await c.get("db")
    .insert(contactSigns)
    .values({ studentId, date, signedBy: user.id, note: clip(note, 200) || null })
    .onConflictDoUpdate({
      target: [contactSigns.studentId, contactSigns.date],
      set: { note: clip(note, 200) || null, signedBy: user.id },
    });
  return c.json({ ok: true });
});

/** 導師查看全班簽閱狀況 */
contact.get("/signs", async (c) => {
  const user = c.get("user")!;
  if (!user.roles.homeroom) return c.json({ error: "僅限導師" }, 403);
  const date = c.req.query("date") ?? twDate();
  if (!isDate(date)) return c.json({ error: "日期格式錯誤" }, 400);
  const db = c.get("db");
  const rows = await db
    .select({
      studentId: students.id,
      seatNo: students.seatNo,
      name: students.name,
      signedAt: contactSigns.signedAt,
      note: contactSigns.note,
    })
    .from(students)
    .leftJoin(contactSigns, and(eq(contactSigns.studentId, students.id), eq(contactSigns.date, date)))
    .where(eq(students.classId, c.get("classId")))
    .orderBy(asc(students.seatNo))
    .all();
  return c.json({ date, rows });
});
