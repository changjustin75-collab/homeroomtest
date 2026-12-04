import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { and, eq } from "drizzle-orm";
import { isSet, type AppEnv } from "../env";
import { users } from "../db/schema";
import { startSession, endSession } from "../lib/session";
import { decodeJwtPayload, newId } from "../lib/util";

/**
 * OAuth 2.0 Authorization Code 流程（Google / LINE）
 * id_token 是伺服器直接從 token 端點經 TLS 取得，依 OIDC 規範可不再驗簽。
 */
const PROVIDERS = {
  google: {
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scope: "openid email profile",
    id: (env: AppEnv["Bindings"]) => env.GOOGLE_CLIENT_ID ?? "",
    secret: (env: AppEnv["Bindings"]) => env.GOOGLE_CLIENT_SECRET ?? "",
  },
  line: {
    authUrl: "https://access.line.me/oauth2/v2.1/authorize",
    tokenUrl: "https://api.line.me/oauth2/v2.1/token",
    scope: "openid profile",
    id: (env: AppEnv["Bindings"]) => env.LINE_CHANNEL_ID ?? "",
    secret: (env: AppEnv["Bindings"]) => env.LINE_CHANNEL_SECRET ?? "",
  },
} as const;
export type Provider = keyof typeof PROVIDERS;

export const auth = new Hono<AppEnv>();

/** 回呼網址由目前網域自動推算，不必設定 APP_URL */
const callbackUrl = (reqUrl: string, provider: string) =>
  `${new URL(reqUrl).origin}/api/auth/${provider}/callback`;

export const providerReady = (env: AppEnv["Bindings"], p: Provider) =>
  isSet(PROVIDERS[p].id(env)) && isSet(PROVIDERS[p].secret(env));

auth.get("/:provider", (c) => {
  const provider = c.req.param("provider") as Provider;
  const p = PROVIDERS[provider];
  if (!p || !providerReady(c.env, provider)) return c.text("此登入方式尚未設定，請洽導師", 400);

  const state = crypto.randomUUID();
  setCookie(c, "oauth_state", state, {
    httpOnly: true, secure: true, sameSite: "Lax", path: "/api/auth", maxAge: 600,
  });
  const url = new URL(p.authUrl);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: p.id(c.env),
    redirect_uri: callbackUrl(c.req.url, provider),
    scope: p.scope,
    state,
  }).toString();
  return c.redirect(url.toString());
});

auth.get("/:provider/callback", async (c) => {
  const provider = c.req.param("provider") as Provider;
  const p = PROVIDERS[provider];
  const { code, state } = c.req.query();
  const saved = getCookie(c, "oauth_state");
  deleteCookie(c, "oauth_state", { path: "/api/auth" });
  if (!p || !code || !state || state !== saved) return c.text("登入驗證失敗，請重試", 400);

  const tokenRes = await fetch(p.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: callbackUrl(c.req.url, provider),
      client_id: p.id(c.env),
      client_secret: p.secret(c.env),
    }),
  });
  if (!tokenRes.ok) return c.text("登入失敗（token）", 400);
  const { id_token } = (await tokenRes.json()) as { id_token?: string };
  if (!id_token) return c.text("登入失敗（id_token）", 400);

  const claims = decodeJwtPayload<{ sub: string; email?: string; name?: string; aud: string }>(id_token);
  if (claims.aud !== p.id(c.env)) return c.text("登入失敗（aud）", 400);

  const db = c.get("db");
  let user = await db
    .select()
    .from(users)
    .where(and(eq(users.provider, provider), eq(users.providerSub, claims.sub)))
    .get();

  const nowSec = Math.floor(Date.now() / 1000);
  if (!user) {
    user = {
      id: newId("u_"),
      provider,
      providerSub: claims.sub,
      email: claims.email ?? null,
      displayName: claims.name ?? "使用者",
      createdAt: nowSec,
      lastLoginAt: nowSec,
    };
    await db.insert(users).values(user);
  } else {
    await db.update(users).set({ lastLoginAt: nowSec }).where(eq(users.id, user.id));
  }

  await startSession(c, user.id);
  // 尚未完成首次設定 → 回到設定精靈
  return c.redirect(c.get("cfg").classId ? "/" : "/#/setup");
});

auth.post("/logout", (c) => {
  endSession(c);
  return c.json({ ok: true });
});
