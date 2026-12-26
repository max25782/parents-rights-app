import { InjectQueue, Processor, WorkerHost } from "@nestjs/bullmq";
import { Injectable, OnModuleInit } from "@nestjs/common";
import type { Queue } from "bullmq";
import { REMINDERS_QUEUE } from "../queue/queue.constants";
import { RemindersService } from "./reminders.service";

@Injectable()
export class RemindersScheduler implements OnModuleInit {
  constructor(@InjectQueue(REMINDERS_QUEUE) private readonly queue: Queue) {}
  async onModuleInit() {
    await this.queue.upsertJobScheduler("reminders-send", { pattern: "*/15 * * * *" }, { name: "send", opts: { removeOnComplete: 24, removeOnFail: 100 } }); // каждые 15 минут
  }
}

@Processor(REMINDERS_QUEUE)
export class RemindersProcessor extends WorkerHost {
  constructor(private readonly reminders: RemindersService) {
    super();
  }
  async process() {
    return this.reminders.sendDue();
  }
}
