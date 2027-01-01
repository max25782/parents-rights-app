import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  // прямое подключение для CLI; сам краулер ходит через DATABASE_URL (src/db.ts).
  // Заглушка нужна, чтобы prisma generate работал без заполненного .env.
  datasource: { url: process.env.DIRECT_URL ?? "postgresql://placeholder@localhost:5432/kb" },
});
