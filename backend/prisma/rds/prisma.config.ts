import "dotenv/config";
import { defineConfig } from "prisma/config";

// Данные родителей (RDS Postgres). Пути считаются от папки этого файла.
export default defineConfig({
  schema: "schema.prisma",
  migrations: { path: "migrations" },
  datasource: { url: process.env.RDS_DATABASE_URL ?? "postgresql://placeholder@localhost:5432/rds" },
});
