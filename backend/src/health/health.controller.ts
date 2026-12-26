import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { Public } from "../auth/auth.decorators";
import { KbPrismaService } from "../knowledge/kb-prisma.service";
import { RdsPrismaService } from "../rds/rds-prisma.service";

@Controller("health")
export class HealthController {
  constructor(
    private readonly rds: RdsPrismaService,
    private readonly kb: KbPrismaService,
  ) {}

  @Public()
  @Get()
  async check() {
    try {
      await Promise.all([this.rds.$queryRaw`SELECT 1`, this.kb.$queryRaw`SELECT 1`]);
      return { status: "ok" };
    } catch {
      throw new ServiceUnavailableException({ status: "down" });
    }
  }
}
