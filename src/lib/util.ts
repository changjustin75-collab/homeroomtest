/** 產生不易猜測的 id */
export const newId = (prefix = "") => prefix + crypto.randomUUID().replace(/-/g, "").slice(0, 20);

/** 綁定碼 / 邀請碼：去掉易混淆字元（0 O 1 I L） */
const CODE_CHARS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export function newCode(len = 8): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
}

const TW_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 台灣日期 YYYY-MM-DD */
export function twDate(d = new Date()): string {
  return new Date(d.getTime() + TW_OFFSET_MS).toISOString().slice(0, 10);
}

/** 台灣時間的「當日分鐘數」0–1439 */
export function twMinutes(d = new Date()): number {
  const t = new Date(d.getTime() + TW_OFFSET_MS);
  return t.getUTCHours() * 60 + t.getUTCMinutes();
}

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

/** 是否位於勿擾時段（支援跨午夜，例如 21:00–07:00） */
export function inQuietHours(
  start: string | null | undefined,
  end: string | null | undefined,
  nowMin = twMinutes(),
): boolean {
  if (!start || !end) return false;
  const s = toMin(start);
  const e = toMin(end);
  if (s === e) return false;
  return s < e ? nowMin >= s && nowMin < e : nowMin >= s || nowMin < e;
}

export const isDate = (s: unknown): s is string =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

export const isHHMM = (s: unknown): s is string =>
  typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

export const clip = (s: unknown, max: number): string =>
  typeof s === "string" ? s.trim().slice(0, max) : "";

/** 解開 JWT payload（僅用於「直接從 OAuth token 端點經 TLS 取得」的 id_token） */
export function decodeJwtPayload<T = Record<string, unknown>>(jwt: string): T {
  const part = jwt.split(".")[1];
  const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
  const json = new TextDecoder().decode(
    Uint8Array.from(atob(b64 + "===".slice((b64.length + 3) % 4)), (c) => c.charCodeAt(0)),
  );
  return JSON.parse(json) as T;
}
