import "dotenv/config";
import { defineConfig } from "prisma/config";

// База знаний (Neon). Пути считаются от папки этого файла.
// CLI (migrate) ходит напрямую (DIRECT_URL); приложение через pooler (DATABASE_URL), см. kb-prisma.service.ts.
export default defineConfig({
  schema: "schema.prisma",
  migrations: { path: "migrations" },
  datasource: { url: process.env.DIRECT_URL ?? "postgresql://placeholder@localhost:5432/kb" },
});
