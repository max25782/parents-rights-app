import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { PrismaClient } from "../kb/generated/client";

/** Клиент к Supabase Postgres: только публичная база знаний, данных родителей тут нет. */
@Injectable()
export class KbPrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(@Inject(APP_CONFIG) cfg: AppConfig) {
    super({ adapter: new PrismaPg({ connectionString: cfg.KB_DATABASE_URL }) });
  }
  async onModuleInit() {
    await this.$connect();
  }
  async onModuleDestroy() {
    await this.$disconnect();
  }
}
