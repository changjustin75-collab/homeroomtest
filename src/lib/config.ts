import type { DrizzleD1Database } from "drizzle-orm/d1";
import type * as schema from "../db/schema";
import { appConfig } from "../db/schema";

type Db = DrizzleD1Database<typeof schema>;

/**
 * 每個部署各自的設定，存在自己的 D1：
 * - 金鑰（session、VAPID）第一次啟動時自動產生，老師不必手動處理
 * - 班級資料由「首次設定精靈」寫入
 */
export type AppConfig = {
  classId: string | null; // null = 尚未完成首次設定
  className: string;
  schoolYear: number | null;
  origin: string | null;
  sessionSecret: string;
  vapidPublic: string;
  vapidPrivate: string;
};

let cache: { cfg: AppConfig; at: number } | null = null;

const b64url = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function generateSecrets(): Promise<Record<string, string>> {
  const kp = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const pub = (await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer;
  const jwk = (await crypto.subtle.exportKey("jwk", kp.privateKey)) as JsonWebKey;
  return {
    session_secret: b64url(crypto.getRandomValues(new Uint8Array(32))),
    vapid_public: b64url(pub),
    vapid_private: jwk.d!,
  };
}

async function readAll(db: Db) {
  const rows = await db.select().from(appConfig).all();
  return Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, string>;
}

export async function getConfig(db: Db): Promise<AppConfig> {
  // 已完成設定才快取（60 秒），避免設定精靈完成後其他執行個體看到舊狀態
  if (cache && cache.cfg.classId && Date.now() - cache.at < 60_000) return cache.cfg;

  let m = await readAll(db);
  if (!m.session_secret || !m.vapid_public || !m.vapid_private) {
    const gen = await generateSecrets();
    // 多個請求同時初始化時，只有第一個寫入成功；之後重新讀取，確保大家用同一組金鑰
    await db
      .insert(appConfig)
      .values(Object.entries(gen).map(([key, value]) => ({ key, value })))
      .onConflictDoNothing();
    m = await readAll(db);
  }

  const cfg: AppConfig = {
    classId: m.class_id ?? null,
    className: m.class_name ?? "班級",
    schoolYear: m.school_year ? Number(m.school_year) : null,
    origin: m.origin ?? null,
    sessionSecret: m.session_secret,
    vapidPublic: m.vapid_public,
    vapidPrivate: m.vapid_private,
  };
  cache = { cfg, at: Date.now() };
  return cfg;
}

export async function setConfig(db: Db, entries: Record<string, string>) {
  for (const [key, value] of Object.entries(entries)) {
    await db
      .insert(appConfig)
      .values({ key, value })
      .onConflictDoUpdate({ target: appConfig.key, set: { value } });
  }
  cache = null;
}
