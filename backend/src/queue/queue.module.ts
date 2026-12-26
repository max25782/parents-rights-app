import { BullModule } from "@nestjs/bullmq";
import { Global, Module } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { redisConnection } from "./redis";

/** Подключение BullMQ к Redis. В задачах только идентификаторы: текст документов и переписки в Redis не попадает. */
@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      useFactory: (cfg: AppConfig) => ({ connection: redisConnection(cfg.REDIS_URL) }),
      inject: [APP_CONFIG],
    }),
  ],
  exports: [BullModule],
})
export class QueueModule {}
