import { DocumentFollowupService } from "./document-followup.service";
import { documentSignature } from "./document-followup";

interface FakeJob {
  id: string;
  state: string;
  removed: boolean;
  delayChanged: number | null;
  getState: () => Promise<string>;
  remove: () => Promise<void>;
  changeDelay: (ms: number) => Promise<void>;
}

interface FakeDoc {
  id: string;
  childId: string;
  status: string;
  kind: string | null;
  failureCode: string | null;
  s3Key: string;
  uploadedAt: Date;
  fields: { fieldKey: string; value: string; quote: string | null; parentConfirmed: boolean }[];
}

function makeJob(id: string, state: string): FakeJob {
  const job: FakeJob = {
    id,
    state,
    removed: false,
    delayChanged: null,
    getState: async () => job.state,
    remove: async () => {
      job.removed = true;
    },
    changeDelay: async (ms: number) => {
      job.delayChanged = ms;
    },
  };
  return job;
}

describe("пачечный автоответ после документов", () => {
  const childId = "child-1";
  const conversationId = "conv-1";

  function harness(opts: { batchOpen?: boolean; batchAt?: number; docs?: FakeDoc[]; files?: Set<string> } = {}) {
    const jobs = new Map<string, FakeJob>();
    const added: { jobId: string; delay: number }[] = [];
    const messages: string[] = [];
    const conversation = {
      id: conversationId,
      childId,
      state: {
        uiLang: "he",
        docBatchOpen: opts.batchOpen ?? false,
        docBatchAt: opts.batchAt ?? Date.now(),
      } as Record<string, unknown>,
    };
    const docs = opts.docs ?? [];
    const files = opts.files ?? new Set(docs.map((doc) => doc.s3Key));
    const child = { id: childId, nickname: "דני", birthDate: new Date("2018-03-01"), facts: {} };

    const db = {
      conversation: {
        findFirst: async () => conversation,
        update: async ({ data }: { data: { state?: Record<string, unknown> } }) => {
          if (data.state) conversation.state = data.state;
          return conversation;
        },
      },
      child: { findUnique: async () => child },
      document: {
        findMany: async ({ where }: { where: { childId: string; status?: { in: string[] } } }) =>
          docs.filter((doc) => doc.childId === where.childId && (!where.status || where.status.in.includes(doc.status))),
      },
      message: {
        create: async ({ data }: { data: { content: string } }) => {
          messages.push(data.content);
          return data;
        },
      },
    };

    const queue = {
      getJob: async (id: string) => jobs.get(id) ?? null,
      add: async (_name: string, _data: unknown, optsAdd: { jobId: string; delay: number }) => {
        added.push({ jobId: optsAdd.jobId, delay: optsAdd.delay });
        jobs.set(optsAdd.jobId, makeJob(optsAdd.jobId, "delayed"));
      },
    };

    const storage = {
      head: async (key: string) => (files.has(key) ? { size: 10 } : null),
    };

    const service = new DocumentFollowupService(
      db as never,
      { assess: async () => [] } as never,
      queue as never,
      storage as never,
    );

    return { service, jobs, added, messages, conversation, docs };
  }

  const readyDoc = (id: string, fields: FakeDoc["fields"], uploadedAt = new Date()): FakeDoc => ({
    id,
    childId,
    status: "NEEDS_REVIEW",
    kind: "other",
    failureCode: null,
    s3Key: `docs/${id}`,
    uploadedAt,
    fields,
  });

  it("подпись документа включает id, поэтому два файла с одинаковыми полями не сливаются", () => {
    const fields = [{ fieldKey: "disability_percent", value: "50" }];
    const a = documentSignature({ id: "a", kind: "other", status: "NEEDS_REVIEW", failureCode: null, fields });
    const b = documentSignature({ id: "b", kind: "other", status: "NEEDS_REVIEW", failureCode: null, fields });
    expect(a).not.toBe(b);
    expect(a.startsWith("a|")).toBe(true);
  });

  it("активную задачу follow-up не снимает", async () => {
    const { service, jobs, added } = harness();
    const active = makeJob(`followup-${childId}`, "active");
    jobs.set(active.id, active);
    await service.schedule(childId);
    expect(active.removed).toBe(false);
    expect(added).toHaveLength(0);
  });

  it("пока пачка открыта, автоответ не уходит даже если между файлами прошло больше 4 секунд", async () => {
    const { service, messages, added } = harness({
      batchOpen: true,
      batchAt: Date.now() - 5_000,
      docs: [readyDoc("d1", [{ fieldKey: "benefit", value: "החלטת ביטוח לאומי", quote: null, parentConfirmed: false }])],
    });
    await service.deliver(childId);
    expect(messages).toHaveLength(0);
    expect(added.length).toBeGreaterThan(0);
  });

  it("зависший UPLOADING старше 10 минут и документ без файла не держат пачку", async () => {
    const stale: FakeDoc = {
      id: "stale",
      childId,
      status: "UPLOADING",
      kind: null,
      failureCode: null,
      s3Key: "docs/stale",
      uploadedAt: new Date(Date.now() - 11 * 60 * 1000),
      fields: [],
    };
    const missing: FakeDoc = {
      id: "missing",
      childId,
      status: "UPLOADING",
      kind: null,
      failureCode: null,
      s3Key: "docs/missing",
      uploadedAt: new Date(),
      fields: [],
    };
    const { service, messages } = harness({
      batchOpen: false,
      docs: [stale, missing, readyDoc("d1", [{ fieldKey: "benefit", value: "החלטת ביטוח לאומי", quote: null, parentConfirmed: false }])],
      files: new Set(["docs/d1"]),
    });
    await service.deliver(childId);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("יש עוד מסמכים?");
  });

  it("разное время чтения: пока второй файл PROCESSING, сообщение не пишется; после чтения уходит одно", async () => {
    const first = readyDoc("d1", [{ fieldKey: "benefit", value: "החלטת ביטוח לאומי", quote: null, parentConfirmed: false }]);
    const second: FakeDoc = {
      id: "d2",
      childId,
      status: "PROCESSING",
      kind: null,
      failureCode: null,
      s3Key: "docs/d2",
      uploadedAt: new Date(),
      fields: [],
    };
    const ctx = harness({ batchOpen: false, docs: [first, second], files: new Set(["docs/d1", "docs/d2"]) });
    await ctx.service.deliver(childId);
    expect(ctx.messages).toHaveLength(0);
    second.status = "NEEDS_REVIEW";
    second.kind = "medical";
    second.fields = [{ fieldKey: "benefit", value: "מסמך רפואי", quote: null, parentConfirmed: false }];
    await ctx.service.deliver(childId);
    expect(ctx.messages).toHaveLength(1);
  });

  it("после активной задачи недостающие документы уходят отдельным сообщением", async () => {
    const first = readyDoc("d1", [{ fieldKey: "benefit", value: "החלטת ביטוח לאומי", quote: null, parentConfirmed: false }]);
    const ctx = harness({ batchOpen: false, docs: [first] });
    await ctx.service.deliver(childId);
    expect(ctx.messages).toHaveLength(1);
    ctx.docs.push(readyDoc("d2", [{ fieldKey: "benefit", value: "מסמך רפואי", quote: null, parentConfirmed: false }]));
    await ctx.service.deliver(childId);
    expect(ctx.messages).toHaveLength(2);
  });
});
