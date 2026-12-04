import { Hono } from "hono";
import { eq, sql } from "drizzle-orm";
import type { AppEnv, CurrentUser } from "../env";
import { images, conversations } from "../db/schema";
import { requireLogin, isTeacher } from "../lib/session";
import { newId } from "../lib/util";

/**
 * 圖片：前端先壓縮（長邊 1280px、WebP/JPEG），再上傳存入 D1。
 * - 單張上限 1.5 MB（D1 單筆資料上限約 2 MB）
 * - 全部圖片總量超過 400 MB 時停止上傳（D1 免費方案每庫 500 MB）
 */
export const MAX_IMAGE_BYTES = 1_500_000;
export const MAX_TOTAL_BYTES = 400_000_000;
const MIMES = ["image/webp", "image/jpeg", "image/png"];

export const imagesRoute = new Hono<AppEnv>();
imagesRoute.use("*", requireLogin);

/** 是否能看這個班的聯絡簿（老師或已核准家長） */
const canSeeContact = (u: CurrentUser) => isTeacher(u) || u.roles.parentOf.length > 0;

/** 上傳：POST /api/images?kind=contact 或 ?kind=message&conv=對話id，body 為圖片二進位 */
imagesRoute.post("/", async (c) => {
  const user = c.get("user")!;
  const kind = c.req.query("kind");
  const mime = (c.req.header("content-type") ?? "").split(";")[0].trim();
  if (!MIMES.includes(mime)) return c.json({ error: "只接受 WebP、JPEG、PNG 圖片" }, 400);

  const db = c.get("db");
  let refId: string | null = null;
  if (kind === "contact") {
    if (!isTeacher(user)) return c.json({ error: "僅限老師" }, 403);
  } else if (kind === "message") {
    const conv = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, c.req.query("conv") ?? ""))
      .get();
    if (!conv || (conv.parentId !== user.id && conv.teacherId !== user.id)) {
      return c.json({ error: "無權限" }, 403);
    }
    refId = conv.id;
  } else {
    return c.json({ error: "參數錯誤" }, 400);
  }

  const buf = await c.req.arrayBuffer();
  if (buf.byteLength === 0) return c.json({ error: "檔案是空的" }, 400);
  if (buf.byteLength > MAX_IMAGE_BYTES) return c.json({ error: "圖片太大（上限 1.5 MB）" }, 413);

  const total = await db
    .select({ bytes: sql<number>`coalesce(sum(${images.size}), 0)` })
    .from(images)
    .get();
  if ((total?.bytes ?? 0) + buf.byteLength > MAX_TOTAL_BYTES) {
    return c.json({ error: "圖片空間已滿，請導師到「管理」清理舊圖片" }, 507);
  }

  const id = newId("img_");
  // 二進位資料直接用 D1 API 寫入（Workers 沒有 Node 的 Buffer）
  await c.env.DB.prepare(
    "INSERT INTO images (id, class_id, uploader_id, kind, ref_id, mime, size, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(id, c.get("classId"), user.id, kind, refId, mime, buf.byteLength, buf)
    .run();
  return c.json({ id, size: buf.byteLength });
});

/** 讀取：GET /api/images/:id（依用途檢查權限） */
imagesRoute.get("/:id", async (c) => {
  const user = c.get("user")!;
  const db = c.get("db");
  const meta = await db
    .select({ kind: images.kind, refId: images.refId, mime: images.mime, uploaderId: images.uploaderId, classId: images.classId })
    .from(images)
    .where(eq(images.id, c.req.param("id")))
    .get();
  if (!meta || meta.classId !== c.get("classId")) return c.json({ error: "找不到圖片" }, 404);

  if (meta.kind === "contact") {
    // 尚未附到聯絡簿的圖片只有上傳者能看（預覽用）
    if (!meta.refId ? meta.uploaderId !== user.id : !canSeeContact(user)) {
      return c.json({ error: "無權限" }, 403);
    }
  } else {
    const conv = await db
      .select({ parentId: conversations.parentId, teacherId: conversations.teacherId, studentId: conversations.studentId })
      .from(conversations)
      .where(eq(conversations.id, meta.refId ?? ""))
      .get();
    const allowed =
      !!conv &&
      ((conv.teacherId === user.id) ||
        (conv.parentId === user.id && user.roles.parentOf.includes(conv.studentId)));
    if (!allowed) {
      return c.json({ error: "無權限" }, 403);
    }
  }

  const row = await c.env.DB.prepare("SELECT data FROM images WHERE id = ?")
    .bind(c.req.param("id"))
    .first<{ data: ArrayBuffer | number[] }>();
  if (!row) return c.json({ error: "找不到圖片" }, 404);
  const body = row.data instanceof ArrayBuffer ? row.data : new Uint8Array(row.data);
  return new Response(body, {
    headers: {
      "content-type": meta.mime,
      // 圖片內容不會變，允許瀏覽器快取一天（只存在該使用者自己的瀏覽器）
      "cache-control": "private, max-age=86400, immutable",
      "x-content-type-options": "nosniff",
    },
  });
});

/** 把上傳後的聯絡簿圖片附到某筆聯絡簿（只能附自己上傳、尚未使用的） */
export async function attachContactImages(
  env: AppEnv["Bindings"],
  userId: string,
  entryId: string,
  ids: string[],
): Promise<string[]> {
  const ok: string[] = [];
  for (const id of ids.slice(0, 4)) {
    const r = await env.DB.prepare(
      "UPDATE images SET ref_id = ? WHERE id = ? AND uploader_id = ? AND kind = 'contact' AND (ref_id IS NULL OR ref_id = ?)",
    )
      .bind(entryId, id, userId, entryId)
      .run();
    if (r.meta.changes > 0) ok.push(id);
  }
  return ok;
}

/** 刪除某筆聯絡簿的圖片（不在新清單中的） */
export async function deleteContactImages(env: AppEnv["Bindings"], entryId: string, keep: string[] = []) {
  if (keep.length === 0) {
    await env.DB.prepare("DELETE FROM images WHERE kind = 'contact' AND ref_id = ?").bind(entryId).run();
  } else {
    const ph = keep.map(() => "?").join(",");
    await env.DB.prepare(`DELETE FROM images WHERE kind = 'contact' AND ref_id = ? AND id NOT IN (${ph})`)
      .bind(entryId, ...keep)
      .run();
  }
}

/** Cron：清掉上傳超過一天卻沒附到聯絡簿的圖片 */
export async function cleanupOrphanImages(env: AppEnv["Bindings"]) {
  const cutoff = Math.floor(Date.now() / 1000) - 86400;
  await env.DB.prepare("DELETE FROM images WHERE kind = 'contact' AND ref_id IS NULL AND created_at < ?")
    .bind(cutoff)
    .run();
}

/** 用量統計（管理頁顯示） */
export async function imageUsage(db: AppEnv["Variables"]["db"]) {
  const r = await db
    .select({ count: sql<number>`count(*)`, bytes: sql<number>`coalesce(sum(${images.size}), 0)` })
    .from(images)
    .get();
  return { count: r?.count ?? 0, bytes: r?.bytes ?? 0, limit: MAX_TOTAL_BYTES };
}

