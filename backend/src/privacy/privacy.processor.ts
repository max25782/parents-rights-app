import { InjectQueue, Processor, WorkerHost } from "@nestjs/bullmq";
import { Injectable, OnModuleInit } from "@nestjs/common";
import type { Job, Queue } from "bullmq";
import { PRIVACY_QUEUE } from "../queue/queue.constants";
import { NoticeService } from "./notice.service";
import { SweeperService } from "./sweeper.service";

/** Регистрирует расписание в BullMQ (Redis). Повторный запуск приложения не плодит дубли. */
@Injectable()
export class PrivacyScheduler implements OnModuleInit {
  constructor(@InjectQueue(PRIVACY_QUEUE) private readonly queue: Queue) {}

  async onModuleInit() {
    const opts = { removeOnComplete: 24, removeOnFail: 100 };
    await this.queue.upsertJobScheduler("retention-sweep", { pattern: "0 * * * *" }, { name: "sweep", opts }); // каждый час
    await this.queue.upsertJobScheduler("retention-notify", { pattern: "0 6 * * *" }, { name: "notify", opts }); // раз в день
  }
}

@Processor(PRIVACY_QUEUE)
export class PrivacyProcessor extends WorkerHost {
  constructor(
    private readonly sweeper: SweeperService,
    private readonly notices: NoticeService,
  ) {
    super();
  }

  async process(job: Job) {
    switch (job.name) {
      case "sweep":
        return this.sweeper.sweep();
      case "notify":
        return this.notices.notifyUpcoming();
      default:
        throw new Error(`неизвестная задача ${job.name}`);
    }
  }
}
