import { Global, Module } from "@nestjs/common";
import { RdsPrismaService } from "./rds-prisma.service";

@Global()
@Module({ providers: [RdsPrismaService], exports: [RdsPrismaService] })
export class RdsModule {}
