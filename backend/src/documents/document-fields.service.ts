import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { diagnosisCodes, FACTS, mergeDiagnosisCodes, sanitizeFacts, withDiagnoses } from "../knowledge/fact-catalog";
import { canonicalDiagnosis, isUsableFactValue } from "./extraction-validation";
import { AuditService } from "../privacy/audit.service";
import { RdsPrismaService } from "../rds/rds-prisma.service";

/** Поля, которые родитель может ввести вручную, если документ не прочитался. */
export const MANUAL_KEYS = ["diagnosis", "disability_percent", "decision", "decision_date", "appeal_deadline", "benefit"] as const;

/**
 * Подтверждение прочитанного: ничего не попадает в профиль семьи, пока родитель не подтвердил поле.
 * Подтверждённые поля из каталога фактов уходят в карточку ребёнка, диагноз становится Diagnosis со ссылкой на документ.
 */
@Injectable()
export class DocumentFieldsService {
  constructor(
    private readonly db: RdsPrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(ownerId: string, documentId: string) {
    const doc = await this.mine(ownerId, documentId);
    const fields = await this.db.extractedField.findMany({ where: { documentId }, orderBy: { fieldKey: "asc" } });
    return {
      documentId,
      status: doc.status,
      kind: doc.kind,
      failureCode: doc.failureCode,
      /** есть ли у документа ребёнок: без него подтверждённые факты некуда записать */
      childId: doc.childId,
      /** письмо об отказе: интерфейс предлагает открыть обжалование */
      suggestAppeal: doc.kind === "refusal",
      fields: fields.map((f) => ({ id: f.id, fieldKey: f.fieldKey, value: f.value, page: f.page, quote: f.quote, ocrMatch: f.ocrMatch, parentConfirmed: f.parentConfirmed })),
    };
  }

  /** Ручной ввод: родитель сам вводит значение, поле сразу считается подтверждённым. */
  async addManual(ownerId: string, documentId: string, input: { fieldKey: string; value: string }) {
    const doc = await this.mine(ownerId, documentId);
    if (!(MANUAL_KEYS as readonly string[]).includes(input.fieldKey)) throw new BadRequestException({ code: "UNKNOWN_FIELD" });
    if (!isUsableFactValue(input.fieldKey, input.value)) throw new BadRequestException({ code: "INVALID_FIELD" });
    const f = await this.db.extractedField.create({ data: { documentId, fieldKey: input.fieldKey, value: input.value, parentConfirmed: true } });
    await this.applyConfirmed(doc, [f]);
    await this.finishIfAllConfirmed(documentId);
    await this.audit.log(ownerId, "document.field.manual", "Document", documentId);
    return { id: f.id };
  }

  /** fields: исправления значений (по id); confirmAll: подтвердить всё остальное как есть. */
  async confirm(ownerId: string, documentId: string, input: { fields?: { id: string; value?: string }[]; confirmAll?: boolean }) {
    const doc = await this.mine(ownerId, documentId);
    const all = await this.db.extractedField.findMany({ where: { documentId } });
    const byId = new Map(all.map((f) => [f.id, f]));
    for (const e of input.fields ?? []) if (!byId.has(e.id)) throw new NotFoundException();

    const confirmedIds = new Set<string>((input.fields ?? []).map((e) => e.id));
    if (input.confirmAll) for (const f of all) confirmedIds.add(f.id);

    await this.db.$transaction(
      [...confirmedIds].map((id) => {
        const edit = input.fields?.find((e) => e.id === id);
        return this.db.extractedField.update({
          where: { id },
          // исправленное руками значение больше не совпадает с чтением: отметку ocrMatch снимаем
          data: { parentConfirmed: true, ...(edit?.value !== undefined ? { value: edit.value, ocrMatch: null, quote: null } : {}) },
        });
      }),
    );
    const confirmed = await this.db.extractedField.findMany({ where: { id: { in: [...confirmedIds] } } });
    await this.applyConfirmed(doc, confirmed);
    await this.finishIfAllConfirmed(documentId);
    await this.audit.log(ownerId, "document.field.confirm", "Document", documentId);
    return this.list(ownerId, documentId);
  }

  private async finishIfAllConfirmed(documentId: string) {
    const left = await this.db.extractedField.count({ where: { documentId, parentConfirmed: false } });
    const total = await this.db.extractedField.count({ where: { documentId } });
    if (left === 0 && total > 0) await this.db.document.update({ where: { id: documentId }, data: { status: "READY" } });
  }

  /** Подтверждённое родителем -> профиль ребёнка. */
  private async applyConfirmed(doc: { id: string; childId: string | null }, fields: { fieldKey: string; value: string }[]) {
    if (!doc.childId) return;
    const child = await this.db.child.findUnique({ where: { id: doc.childId }, select: { facts: true } });
    if (!child) return;
    const facts: Record<string, unknown> = {};
    const confirmedCodes: string[] = [];
    for (const f of fields) {
      if (!isUsableFactValue(f.fieldKey, f.value)) continue;
      if (f.fieldKey === "diagnosis") {
        const code = canonicalDiagnosis(f.value);
        if (!code) continue;
        confirmedCodes.push(code);
        const exists = await this.db.diagnosis.findFirst({ where: { childId: doc.childId, code } });
        if (!exists) await this.db.diagnosis.create({ data: { childId: doc.childId, code, sourceDocumentId: doc.id, confirmedByParent: true } });
      } else if (FACTS[f.fieldKey]) {
        Object.assign(facts, sanitizeFacts({ [f.fieldKey]: FACTS[f.fieldKey].type === "int" ? Number(f.value) : f.value }));
      }
    }
    const stored = await this.db.diagnosis.findMany({ where: { childId: doc.childId, confirmedByParent: true }, select: { code: true } });
    const merged = withDiagnoses(
      { ...(child.facts as Record<string, unknown>), ...facts },
      mergeDiagnosisCodes(stored.map((row) => row.code), diagnosisCodes(child.facts as Record<string, unknown>), confirmedCodes),
    );
    if (Object.keys(facts).length || confirmedCodes.length) {
      await this.db.child.update({ where: { id: doc.childId }, data: { facts: merged as object } });
    }
  }

  private async mine(ownerId: string, id: string) {
    const doc = await this.db.document.findFirst({ where: { id, ownerId } });
    if (!doc) throw new NotFoundException();
    return doc;
  }
}
