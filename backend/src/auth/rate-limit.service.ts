import { HttpException, Inject, Injectable, OnModuleDestroy } from "@nestjs/common";
import Redis from "ioredis";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { redisConnection } from "../queue/redis";
import { sha256 } from "./crypto";

/** Защита от перебора паролей и кодов: счётчик в Redis с окном. */
@Injectable()
export class RateLimitService implements OnModuleDestroy {
  private readonly redis: Redis;

  constructor(@Inject(APP_CONFIG) cfg: AppConfig) {
    this.redis = new Redis(redisConnection(cfg.REDIS_URL));
  }

  async hit(action: string, subject: string, limit: number, windowSeconds: number): Promise<void> {
    const key = `auth:rl:${action}:${sha256(subject)}`;
    const [[, count]] = (await this.redis.multi().incr(key).expire(key, windowSeconds, "NX").exec()) as [[Error | null, number]];
    if (count > limit) throw new HttpException({ code: "TOO_MANY_ATTEMPTS" }, 429);
  }

  async onModuleDestroy() {
    await this.redis.quit();
  }
}
