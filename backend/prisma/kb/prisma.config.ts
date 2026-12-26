import "dotenv/config";
import { defineConfig } from "prisma/config";

// База знаний (Supabase). Пути считаются от папки этого файла.
export default defineConfig({
  schema: "schema.prisma",
  migrations: { path: "migrations" },
  datasource: { url: process.env.KB_DATABASE_URL ?? "postgresql://placeholder@localhost:5432/kb" },
});
