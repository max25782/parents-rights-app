import { Injectable } from "@nestjs/common";
import { RdsPrismaService } from "../rds/rds-prisma.service";

/** Данные для главного экрана («Ваш путь»): статусы шагов одним запросом. */
@Injectable()
export class OverviewService {
  constructor(private readonly db: RdsPrismaService) {}

  async get(ownerId: string) {
    const [children, conversations, documents, needsReview, appeals, nextAppeal] = await Promise.all([
      this.db.child.findMany({ where: { ownerId }, select: { id: true } }),
      this.db.conversation.count({ where: { ownerId } }),
      this.db.document.count({ where: { ownerId, status: { not: "UPLOADING" } } }),
      this.db.document.count({ where: { ownerId, status: "NEEDS_REVIEW" } }),
      this.db.appeal.count({ where: { ownerId, status: { in: ["DRAFTING", "READY"] } } }),
      this.db.appeal.findFirst({ where: { ownerId, status: { in: ["DRAFTING", "READY"] }, deadline: { not: null } }, orderBy: { deadline: "asc" }, select: { id: true, deadline: true } }),
    ]);
    const childIds = children.map((c) => c.id);
    // последняя оценка по каждой льготе
    const assessments = childIds.length ? await this.db.eligibilityAssessment.findMany({ where: { childId: { in: childIds } }, orderBy: { createdAt: "desc" } }) : [];
    const latest = new Map<string, string>();
    for (const a of assessments) if (!latest.has(`${a.childId}:${a.benefitSlug}`)) latest.set(`${a.childId}:${a.benefitSlug}`, a.verdict);
    const likely = [...latest.values()].filter((v) => v === "LIKELY").length;
    return {
      children: children.length,
      conversation: { started: conversations > 0 },
      documents: { count: documents, needsReview },
      rights: { likely, calculated: latest.size > 0 },
      appeals: { open: appeals, nextDeadline: nextAppeal?.deadline ?? null, nextAppealId: nextAppeal?.id ?? null },
    };
  }
}
