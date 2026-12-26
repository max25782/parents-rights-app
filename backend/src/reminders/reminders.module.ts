import { BullModule } from "@nestjs/bullmq";
import { Module } from "@nestjs/common";
import { PrivacyModule } from "../privacy/privacy.module";
import { REMINDERS_QUEUE } from "../queue/queue.constants";
import { RemindersController } from "./reminders.controller";
import { RemindersProcessor, RemindersScheduler } from "./reminders.processor";
import { RemindersService } from "./reminders.service";

@Module({
  imports: [PrivacyModule, BullModule.registerQueue({ name: REMINDERS_QUEUE })],
  controllers: [RemindersController],
  providers: [RemindersService, RemindersScheduler, RemindersProcessor],
  exports: [RemindersService],
})
export class RemindersModule {}
