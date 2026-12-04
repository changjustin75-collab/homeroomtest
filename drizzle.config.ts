import { defineConfig } from "drizzle-kit";

// 只用來「產生」SQL migration；套用到 D1 用 wrangler d1 migrations apply
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./migrations",
});
