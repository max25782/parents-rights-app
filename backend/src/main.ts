import "dotenv/config";
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { loadConfig } from "./config/config";

async function bootstrap() {
  const cfg = loadConfig(); // падаем сразу, если окружение настроено неверно
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix("api");
  app.enableCors({ origin: cfg.CORS_ORIGINS.split(",").map((s) => s.trim()), credentials: true });
  app.enableShutdownHooks();
  await app.listen(cfg.PORT);
}

bootstrap();
