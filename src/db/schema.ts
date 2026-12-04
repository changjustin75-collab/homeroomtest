/**
 * 導師資訊管理系統 — D1 資料表（Drizzle ORM）
 *
 * 設計原則
 * 1. 個資最小化：不存身分證、生日、住址、電話；請假只存假別分類，不存病名。
 * 2. 預留整合：所有班級資料都帶 school_id / class_id，現在填固定值，
 *    將來併入學校系統時不必改 schema。
 * 3. 查詢一定走索引：D1 依「讀取列數」計費，全表掃描會很快吃掉額度。
 */
import { sql } from "drizzle-orm";
import {
  blob,
  sqliteTable,
  text,
  integer,
  primaryKey,
  index,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const now = sql`(unixepoch())`;

/* ---------- 班級 ---------- */
export const classes = sqliteTable("classes", {
  id: text("id").primaryKey(), // 例：c-2026-701
  schoolId: text("school_id").notNull().default("default"),
  name: text("name").notNull(), // 例：七年一班
  schoolYear: integer("school_year").notNull(), // 民國學年度，例：115
  createdAt: integer("created_at").notNull().default(now),
});

/* ---------- 使用者（只存登入需要的最少資料） ---------- */
export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    provider: text("provider", { enum: ["google", "line"] }).notNull(),
    providerSub: text("provider_sub").notNull(), // OAuth 的唯一識別碼
    email: text("email"), // LINE 可能沒有
    displayName: text("display_name").notNull(),
    createdAt: integer("created_at").notNull().default(now),
    lastLoginAt: integer("last_login_at"),
  },
  (t) => [uniqueIndex("users_provider_sub").on(t.provider, t.providerSub)],
);

/* ---------- 班級成員：導師 / 科任 ---------- */
export const classMembers = sqliteTable(
  "class_members",
  {
    classId: text("class_id").notNull().references(() => classes.id),
    userId: text("user_id").notNull().references(() => users.id),
    role: text("role", { enum: ["homeroom", "subject"] }).notNull(),
    subject: text("subject"), // 科任科目，例：數學
    createdAt: integer("created_at").notNull().default(now),
  },
  (t) => [
    primaryKey({ columns: [t.classId, t.userId] }),
    index("class_members_user").on(t.userId),
  ],
);

/* ---------- 邀請碼：邀請科任加入 ---------- */
export const inviteCodes = sqliteTable("invite_codes", {
  code: text("code").primaryKey(),
  classId: text("class_id").notNull().references(() => classes.id),
  role: text("role", { enum: ["subject"] }).notNull(),
  subject: text("subject").notNull(),
  expiresAt: integer("expires_at").notNull(),
  usedBy: text("used_by").references(() => users.id),
  usedAt: integer("used_at"),
});

/* ---------- 學生（只存座號與姓名） ---------- */
export const students = sqliteTable(
  "students",
  {
    id: text("id").primaryKey(),
    classId: text("class_id").notNull().references(() => classes.id),
    seatNo: integer("seat_no").notNull(),
    name: text("name").notNull(),
    // 一人一組綁定碼，紙本發回家；不可全班共用
    bindCode: text("bind_code").notNull(),
    createdAt: integer("created_at").notNull().default(now),
  },
  (t) => [
    uniqueIndex("students_class_seat").on(t.classId, t.seatNo),
    uniqueIndex("students_bind_code").on(t.bindCode),
  ],
);

/* ---------- 家長綁定（需導師審核） ---------- */
export const guardians = sqliteTable(
  "guardians",
  {
    id: text("id").primaryKey(),
    studentId: text("student_id").notNull().references(() => students.id),
    userId: text("user_id").notNull().references(() => users.id),
    relation: text("relation").notNull(), // 父 / 母 / 祖父母 / 其他
    status: text("status", { enum: ["pending", "approved", "revoked"] })
      .notNull()
      .default("pending"),
    createdAt: integer("created_at").notNull().default(now),
    reviewedAt: integer("reviewed_at"),
  },
  (t) => [
    uniqueIndex("guardians_student_user").on(t.studentId, t.userId),
    index("guardians_user").on(t.userId),
    index("guardians_status").on(t.status),
  ],
);

/* ---------- 聯絡簿：每位老師每天每科一筆 ---------- */
export const contactEntries = sqliteTable(
  "contact_entries",
  {
    id: text("id").primaryKey(),
    classId: text("class_id").notNull().references(() => classes.id),
    date: text("date").notNull(), // YYYY-MM-DD（台灣日期）
    authorId: text("author_id").notNull().references(() => users.id),
    subject: text("subject").notNull(), // 導師填「班級事務」
    content: text("content").notNull(),
    imageIds: text("image_ids"), // 附圖 id，以逗號分隔（最多 4 張）
    createdAt: integer("created_at").notNull().default(now),
    updatedAt: integer("updated_at"),
  },
  (t) => [index("contact_class_date").on(t.classId, t.date)],
);

/* ---------- 家長簽閱 ---------- */
export const contactSigns = sqliteTable(
  "contact_signs",
  {
    studentId: text("student_id").notNull().references(() => students.id),
    date: text("date").notNull(),
    signedBy: text("signed_by").notNull().references(() => users.id),
    note: text("note"), // 家長回覆（選填，限 200 字）
    signedAt: integer("signed_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.studentId, t.date] })],
);

/* ---------- 請假：只存假別，不存病名 ---------- */
export const leaveRequests = sqliteTable(
  "leave_requests",
  {
    id: text("id").primaryKey(),
    studentId: text("student_id").notNull().references(() => students.id),
    requestedBy: text("requested_by").notNull().references(() => users.id),
    type: text("type", { enum: ["sick", "personal", "official", "other"] }).notNull(),
    startDate: text("start_date").notNull(),
    endDate: text("end_date").notNull(),
    periods: text("periods"), // 例："1,2,3" 表示第1–3節；null 表示整天
    note: text("note"), // 限 100 字，前端提醒勿填病名
    status: text("status", { enum: ["pending", "approved", "rejected", "cancelled"] })
      .notNull()
      .default("pending"),
    reviewedBy: text("reviewed_by").references(() => users.id),
    reviewedAt: integer("reviewed_at"),
    createdAt: integer("created_at").notNull().default(now),
  },
  (t) => [
    index("leave_student").on(t.studentId),
    index("leave_status").on(t.status),
  ],
);

/* ---------- Web Push 訂閱（一人可多裝置） ---------- */
export const pushSubscriptions = sqliteTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    createdAt: integer("created_at").notNull().default(now),
  },
  (t) => [
    uniqueIndex("push_endpoint").on(t.endpoint),
    index("push_user").on(t.userId),
  ],
);

/* ---------- 使用者設定：勿擾時段（台灣時間 HH:MM） ---------- */
export const userSettings = sqliteTable("user_settings", {
  userId: text("user_id").primaryKey().references(() => users.id),
  quietStart: text("quiet_start"), // 例："21:00"
  quietEnd: text("quiet_end"), // 例："07:00"
});

/* ---------- 勿擾期間暫存的通知，時段結束後補發 ---------- */
export const deferredNotifications = sqliteTable(
  "deferred_notifications",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id),
    title: text("title").notNull(),
    body: text("body").notNull(),
    url: text("url"),
    createdAt: integer("created_at").notNull().default(now),
  },
  (t) => [index("deferred_user").on(t.userId)],
);

/* ---------- 稽核紀錄：誰在何時做了什麼（審核、撤銷、刪除） ---------- */
export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: text("user_id"),
    action: text("action").notNull(), // 例：guardian.approve
    target: text("target"),
    createdAt: integer("created_at").notNull().default(now),
  },
  (t) => [index("audit_created").on(t.createdAt)],
);

/* ---------- 系統設定（自動產生的金鑰、班級設定）---------- */
// key: session_secret / vapid_public / vapid_private / class_id / class_name / school_year / origin
export const appConfig = sqliteTable("app_config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

/* ---------- 親師一對一對話（每位學生 × 家長 × 老師一個對話） ---------- */
export const conversations = sqliteTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    classId: text("class_id").notNull().references(() => classes.id),
    studentId: text("student_id").notNull().references(() => students.id),
    parentId: text("parent_id").notNull().references(() => users.id),
    teacherId: text("teacher_id").notNull().references(() => users.id),
    lastMessageAt: integer("last_message_at"),
    lastSenderId: text("last_sender_id"),
    lastPreview: text("last_preview"),
    parentLastRead: integer("parent_last_read").notNull().default(0),
    teacherLastRead: integer("teacher_last_read").notNull().default(0),
    createdAt: integer("created_at").notNull().default(now),
  },
  (t) => [
    uniqueIndex("conv_unique").on(t.studentId, t.parentId, t.teacherId),
    index("conv_parent").on(t.parentId),
    index("conv_teacher").on(t.teacherId),
  ],
);

/* ---------- 訊息：不提供刪除，保留完整紀錄（避免爭議） ---------- */
export const messages = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id").notNull().references(() => conversations.id),
    senderId: text("sender_id").notNull().references(() => users.id),
    body: text("body").notNull(),
    imageId: text("image_id"),
    createdAt: integer("created_at").notNull(), // 毫秒，排序用
  },
  (t) => [index("msg_conv_time").on(t.conversationId, t.createdAt)],
);

/* ---------- 圖片：前端壓縮後存 D1（不需 R2、不需綁信用卡） ---------- */
export const images = sqliteTable(
  "images",
  {
    id: text("id").primaryKey(),
    classId: text("class_id").notNull().references(() => classes.id),
    uploaderId: text("uploader_id").notNull().references(() => users.id),
    kind: text("kind", { enum: ["contact", "message"] }).notNull(),
    refId: text("ref_id"), // contact: 聯絡簿 entry id（附上前為 null）；message: 對話 id
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    data: blob("data", { mode: "buffer" }).notNull(),
    createdAt: integer("created_at").notNull().default(now),
  },
  (t) => [
    index("images_ref").on(t.kind, t.refId),
    index("images_created").on(t.createdAt),
  ],
);
