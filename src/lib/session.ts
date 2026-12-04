import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { sign, verify } from "hono/jwt";
import { and, eq } from "drizzle-orm";
import type { AppEnv, CurrentUser } from "../env";
import { users, classMembers, guardians, students } from "../db/schema";

const COOKIE = "hr_session";
const MAX_AGE = 60 * 60 * 24 * 14; // 14 天

export async function startSession(c: Context<AppEnv>, userId: string) {
  const token = await sign(
    { uid: userId, exp: Math.floor(Date.now() / 1000) + MAX_AGE },
    c.get("cfg").sessionSecret,
    "HS256",
  );
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export function endSession(c: Context<AppEnv>) {
  deleteCookie(c, COOKIE, { path: "/" });
}

/** 讀 cookie → 載入使用者與角色（每次請求約 3 個小查詢，全部走索引） */
export const loadUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set("user", null);
  const token = getCookie(c, COOKIE);
  if (token) {
    try {
      const { uid } = (await verify(token, c.get("cfg").sessionSecret, "HS256")) as { uid: string };
      const db = c.get("db");
      const u = await db.select().from(users).where(eq(users.id, uid)).get();
      const classId = c.get("cfg").classId;
      if (u) {
        const member = !classId ? undefined : await db
          .select()
          .from(classMembers)
          .where(and(eq(classMembers.userId, uid), eq(classMembers.classId, classId)))
          .get();
        const kids = !classId ? [] : await db
          .select({ studentId: guardians.studentId })
          .from(guardians)
          .innerJoin(students, eq(students.id, guardians.studentId))
          .where(
            and(
              eq(guardians.userId, uid),
              eq(guardians.status, "approved"),
              eq(students.classId, classId),
            ),
          )
          .all();
        const user: CurrentUser = {
          id: u.id,
          displayName: u.displayName,
          email: u.email,
          roles: {
            homeroom: member?.role === "homeroom",
            subject: member?.role === "subject" ? member.subject : null,
            parentOf: kids.map((k) => k.studentId),
          },
        };
        c.set("user", user);
      }
    } catch {
      endSession(c);
    }
  }
  await next();
};

/* ---------- 權限守門 ---------- */
export const requireLogin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get("user")) return c.json({ error: "請先登入" }, 401);
  await next();
};

export const requireHomeroom: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get("user")?.roles.homeroom) return c.json({ error: "僅限導師" }, 403);
  await next();
};

export const isTeacher = (u: CurrentUser | null) => !!u && (u.roles.homeroom || !!u.roles.subject);
