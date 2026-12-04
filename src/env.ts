import type { DrizzleD1Database } from "drizzle-orm/d1";
import type * as schema from "./db/schema";
import type { AppConfig } from "./lib/config";

/** 佇列中的一則推播（已展開到單一裝置） */
export type PushJob = {
  subscriptionId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  payload: { title: string; body: string; url?: string };
};

/**
 * 部署時只需設定 3 個 secrets（Deploy 按鈕會出現表單）：
 * SETUP_CODE、GOOGLE_CLIENT_ID、GOOGLE_CLIENT_SECRET
 * LINE 登入為選用，之後可在 Cloudflare 後台加上。
 * 其餘金鑰與班級設定都存在 D1 的 app_config。
 */
export type Env = {
  DB: D1Database;
  PUSH_QUEUE: Queue<PushJob>;
  ASSETS: Fetcher;

  SETUP_CODE?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  LINE_CHANNEL_ID?: string;
  LINE_CHANNEL_SECRET?: string;
};

export type Roles = {
  homeroom: boolean;
  subject: string | null; // 科任科目
  parentOf: string[]; // 已核准綁定的學生 id
};

export type CurrentUser = {
  id: string;
  displayName: string;
  email: string | null;
  roles: Roles;
};

export type AppEnv = {
  Bindings: Env;
  Variables: {
    db: DrizzleD1Database<typeof schema>;
    cfg: AppConfig;
    classId: string; // 已完成設定後才有值
    user: CurrentUser | null;
  };
};

/** 未填或填 pending 視為尚未設定 */
export const isSet = (v: string | undefined) => !!v && v.trim() !== "" && v.trim().toLowerCase() !== "pending";
