import "dotenv/config";
import { Command } from "commander";
import { createBlobStore } from "./blob/blobstore";
import { crawlSource, selectSources } from "./crawl/crawler";
import { formatPreflight, preflight } from "./crawl/preflight";
import { PoliteFetcher } from "./crawl/fetcher";
import { createPlaywrightRenderer, type Renderer } from "./crawl/render";
import { RobotsCache } from "./crawl/robots";
import { createDb } from "./db";
import { extractPending } from "./extract/extract";
import { BedrockLlm } from "./extract/llm";
import { BedrockCohereEmbedder, embedPendingChunks } from "./review/embedder";
import { rebuildCards } from "./search/card";
import { loadMaterials, runExpert } from "./agents/expert";
import { evidenceFromMaterials, runChecker, runCheckers } from "./agents/checker";
import { answerChecked } from "./agents/pipeline";
import { llmFor, llmsFor } from "./llm/models";
import { approveDraft, listDrafts, rejectDraft, showDraft } from "./review/review";
import { staleBenefits } from "./review/stale";
import { seedSources } from "./sources/registry";
import { CohereQueryEmbedder, retrieve, scoreCase } from "./search/search";
import { readFileSync, writeFileSync } from "node:fs";

const USER_AGENT =
  process.env.CRAWLER_USER_AGENT ?? "ParentsRightsBot/0.1 (+contact: set CRAWLER_USER_AGENT with your email)";

const program = new Command().name("kb-crawler");
const log = (m: string) => console.log(m);

program
  .command("seed")
  .description("записать реестр источников (все волны) в базу")
  .action(async () => {
    const db = createDb();
    console.log(await seedSources(db));
    await db.$disconnect();
  });

program
  .command("sources")
  .description("список источников и их статус проверки")
  .action(async () => {
    const db = createDb();
    const all = await db.source.findMany({ orderBy: [{ wave: "asc" }, { slug: "asc" }] });
    for (const s of all) {
      const flag = s.needsCuration ? "НЕ ПРОВЕРЕН" : s.robotsOk === false ? "robots: запрет" : "ok";
      log(`волна ${s.wave}  ${s.slug.padEnd(24)} ${flag.padEnd(14)} ${s.lastCrawledAt?.toISOString() ?? "ещё не обходили"}`);
    }
    await db.$disconnect();
  });

program
  .command("preflight")
  .description("посмотреть, что увидит краулер: robots.txt, доступность адресов, редиректы, признаки JS. Ничего не записывает")
  .option("--source <slug>", "взять адреса из источника в базе")
  .option("--url <url...>", "проверить произвольные адреса")
  .action(async (o) => {
    let urls: string[] = o.url ?? [];
    if (o.source) {
      const db = createDb();
      const s = await db.source.findUniqueOrThrow({ where: { slug: o.source } });
      urls = [...urls, ...s.entryUrls];
      await db.$disconnect();
    }
    if (!urls.length) throw new Error("нужен --source или --url");
    log(formatPreflight(await preflight(urls, USER_AGENT)));
  });

program
  .command("approve-source <slug>")
  .description("отметить, что robots.txt и условия использования проверены человеком")
  .requiredOption("--note <text>", "что именно проверено")
  .option("--robots-ok <bool>", "разрешает ли robots.txt обход", "true")
  .action(async (slug, o) => {
    const db = createDb();
    await db.source.update({
      where: { slug },
      data: { needsCuration: false, robotsOk: o.robotsOk !== "false", tosCheckedAt: new Date(), tosNote: o.note },
    });
    log(`источник ${slug} разрешён к обходу`);
    await db.$disconnect();
  });

program
  .command("crawl")
  .description("обойти источники и сохранить изменившиеся страницы")
  .option("--source <slug>")
  .option("--wave <n>")
  .option("--include-uncurated", "обходить и непроверенные источники (только для ручных проб)")
  .action(async (o) => {
    const db = createDb();
    const fetcher = new PoliteFetcher({ userAgent: USER_AGENT });
    const robots = new RobotsCache((u) => fetcher.fetchText(u), USER_AGENT);
    const blob = createBlobStore();
    const { run, skipped } = await selectSources(db, { slug: o.source, wave: o.wave ? Number(o.wave) : undefined, includeUncurated: o.includeUncurated });
    if (skipped.length) log(`Пропущено (не проверены): ${skipped.map((s) => s.slug).join(", ")}`);

    let renderer: Renderer | undefined;
    try {
      for (const s of run) {
        if (s.renderJs && !renderer) renderer = await createPlaywrightRenderer(USER_AGENT);
        log(`▶ ${s.slug}`);
        const st = await crawlSource({ db, fetcher, robots, blob, renderer, log }, s);
        log(`  ${JSON.stringify(st)}`);
      }
    } finally {
      await renderer?.close();
      await db.$disconnect();
    }
  });

program
  .command("extract")
  .description("модель собирает черновики правил из новых страниц")
  .option("--source <slug>")
  .option("--limit <n>")
  .action(async (o) => {
    const db = createDb();
    const stats = await extractPending({ db, llm: new BedrockLlm(), log }, { sourceSlug: o.source, limit: o.limit ? Number(o.limit) : undefined });
    log(JSON.stringify(stats));
    await db.$disconnect();
  });

program
  .command("stale")
  .description("льготы, которым пора на перепроверку (давно не обновлялись или сумма за прошлый год)")
  .option("--days <n>", "порог давности в днях", "45")
  .action(async (o) => {
    const db = createDb();
    const items = await staleBenefits(db, { days: Number(o.days) });
    if (!items.length) log("устаревших льгот нет");
    for (const i of items) log(`${i.slug.padEnd(48)} ${i.jurisdiction.padEnd(14)} ${i.reasons.join("; ")}`);
    await db.$disconnect();
  });

const review = program.command("review").description("очередь ручной проверки");
review
  .command("list")
  .action(async () => {
    const db = createDb();
    for (const d of await listDrafts(db)) log(`${d.id}  ${d.risk.padEnd(6)} ${d.proposedSlug.padEnd(40)} ${d.rawDocument.url}`);
    await db.$disconnect();
  });
review
  .command("show <id>")
  .action(async (id) => {
    const db = createDb();
    log(await showDraft(db, id));
    await db.$disconnect();
  });
review
  .command("approve <id>")
  .requiredOption("--by <reviewer>", "кто утверждает")
  .option("--note <text>")
  .action(async (id, o) => {
    const db = createDb();
    log(JSON.stringify(await approveDraft(db, id, o.by, o.note)));
    await db.$disconnect();
  });
review
  .command("reject <id>")
  .requiredOption("--by <reviewer>")
  .requiredOption("--note <text>")
  .action(async (id, o) => {
    const db = createDb();
    await rejectDraft(db, id, o.by, o.note);
    log("отклонено");
    await db.$disconnect();
  });

program
  .command("embed")
  .description("посчитать эмбеддинги для утверждённых чанков")
  .action(async () => {
    const db = createDb();
    log(`обработано чанков: ${await embedPendingChunks(db, new BedrockCohereEmbedder())}`);
    await db.$disconnect();
  });

program
  .command("rechunk")
  .description("пересобрать карточки льгот (по одному чанку на льготу); после него запустить embed")
  .action(async () => {
    const db = createDb();
    log(`карточек пересобрано: ${await rebuildCards(db)}`);
    await db.$disconnect();
  });

program
  .command("search <query>")
  .description("поиск по базе знаний: что найдётся по вопросу (для отладки агента-эксперта)")
  .option("--city <jurisdiction>", "город родителя: beer-sheva, haifa, tel-aviv, karnei-shomron; без него только национальные")
  .option("--k <n>", "сколько льгот показать", "5")
  .option("--rewrite", "сначала переписать вопрос на иврит моделью")
  .option("--full", "показать текст чанка целиком")
  .action(async (query, o) => {
    const db = createDb();
    const { query: q, hits } = await retrieve(db, new CohereQueryEmbedder(), o.rewrite ? new BedrockLlm() : null, query, { city: o.city, k: Number(o.k) });
    if (o.rewrite) log(`запрос на иврите: ${q}`);
    for (const h of hits) {
      log(`${h.score.toFixed(3)}  ${h.slug}  [${h.jurisdiction}]  ${h.nameHe}`);
      log(`       ${(o.full ? h.content : h.content.replace(/\s+/g, " ").slice(0, 200))}`);
    }
    await db.$disconnect();
  });

program
  .command("eval-retrieval")
  .description("прогнать набор вопросов (expert.jsonl) через поиск и посчитать, находятся ли нужные льготы")
  .requiredOption("--file <path>", "expert.jsonl")
  .option("--k <n>", "сколько льгот брать на вопрос", "5")
  .option("--rewrite", "переписывать вопрос на иврит моделью")
  .option("--out <path>", "сохранить подробный результат в json")
  .action(async (o) => {
    const db = createDb();
    const embedder = new CohereQueryEmbedder();
    const llm = o.rewrite ? new BedrockLlm() : null;
    const k = Number(o.k);
    const cases = readFileSync(o.file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const rows: unknown[] = [];
    const stat = { PASS: 0, PART: 0, MISS: 0, GAP: 0 } as Record<string, number>;
    const topAnswer: number[] = [];
    const topGap: number[] = [];
    for (const c of cases) {
      const { query: q, hits } = await retrieve(db, embedder, llm, c.question, { city: c.profile?.city, k });
      const expected: string[] = c.expected.must_retrieve ?? [];
      const { status, recall } = scoreCase(expected, hits.map((h) => h.slug));
      stat[status]++;
      const top = hits[0]?.score ?? 0;
      (status === "GAP" ? topGap : topAnswer).push(top);
      const got = hits.map((h) => `${h.slug}(${h.score.toFixed(2)})`).join("  ");
      log(`${c.id} ${status.padEnd(4)} r=${recall.toFixed(2)}  ожидали: ${expected.join(", ") || "-"}`);
      log(`        нашли: ${got}`);
      rows.push({ id: c.id, status, recall, query: q, expected, hits: hits.map((h) => ({ slug: h.slug, jurisdiction: h.jurisdiction, score: h.score, anchor: h.anchor })) });
    }
    const avg = (a: number[]) => (a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(3) : "-");
    const answerable = stat.PASS + stat.PART + stat.MISS;
    log(`\nитого: PASS ${stat.PASS}, PART ${stat.PART}, MISS ${stat.MISS} из ${answerable} вопросов с ответом в базе; вопросов без ответа: ${stat.GAP}`);
    log(`средний top-1 score: с ответом ${avg(topAnswer)}, без ответа ${avg(topGap)} (по разнице подберём порог "данных нет")`);
    if (o.out) writeFileSync(o.out, JSON.stringify(rows, null, 2));
    await db.$disconnect();
  });

program
  .command("ask <question>")
  .description("агент-эксперт: ответ по базе с цитатами")
  .option("--city <jurisdiction>", "город родителя")
  .option("--profile <json>", "профиль семьи, json", "{}")
  .option("--k <n>", "сколько льгот давать эксперту", "8")
  .option("--check", "после ответа запустить проверяющего")
  .action(async (question, o) => {
    const db = createDb();
    const llm = llmFor("expert");
    const profile = { ...JSON.parse(o.profile), ...(o.city ? { city: o.city } : {}) };
    const { hits } = await retrieve(db, new CohereQueryEmbedder(), llm, question, { city: profile.city, k: Number(o.k) });
    const r = await runExpert(llm, question, profile, await loadMaterials(db, hits));
    log(`[${r.answer.status}]\n${r.answer.answerRu}`);
    for (const c of r.answer.claims) log(`  - ${c.text}\n    ${c.slug}: ${c.quoteHe}`);
    if (r.answer.missingInfo.length) log(`уточнить: ${r.answer.missingInfo.join("; ")}`);
    if (r.droppedClaims.length) log(`снято утверждений без подтверждения цитатой: ${r.droppedClaims.length}`);
    if (r.unsupported.length) log(`ВНИМАНИЕ, числа в ответе без опоры в материалах: ${r.unsupported.join(", ")}`);
    if (o.check) {
      const p = await answerChecked(llm, llmsFor("checker"), question, profile, r.materials, r);
      log(`\n=== ПОСЛЕ ПРОВЕРКИ${p.revised ? " (был пересмотр)" : ""}: ${p.status}\n${p.finalRu}`);
      for (const [i, v] of p.verdicts.entries()) {
        log(`проверяющий #${i + 1}: ${v.verdict} (${v.issue})`);
        for (const x of v.problems) log(`  - [${x.issue}] ${x.claim}\n    ${x.explanation}`);
      }
    }
    await db.$disconnect();
  });

program
  .command("eval-expert")
  .description("прогнать expert.jsonl через поиск и агента-эксперта, проверить поведение и обязательные/запрещённые слова")
  .requiredOption("--file <path>", "expert.jsonl")
  .option("--k <n>", "сколько льгот давать эксперту", "8")
  .option("--only <ids>", "только эти id через запятую")
  .option("--out <path>", "сохранить полные ответы в json")
  .option("--check", "после эксперта прогнать ответ через проверяющих (MODEL_CHECKER)")
  .action(async (o) => {
    const db = createDb();
    const llm = llmFor("expert");
    const checkers = o.check ? llmsFor("checker") : [];
    const embedder = new CohereQueryEmbedder();
    const only = o.only ? new Set(String(o.only).split(",")) : null;
    const cases = readFileSync(o.file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((c) => !only || only.has(c.id));
    const norm = (s: string) => s.toLowerCase().replace(/(\d)[ \u00a0,](?=\d{3}\b)/g, "$1").replace(/\s+/g, " ");
    const rows: unknown[] = [];
    const tally = { OK: 0, FAIL: 0 };
    for (const c of cases) {
      let r;
      try {
        const { hits } = await retrieve(db, embedder, llm, c.question, { city: c.profile?.city, k: Number(o.k) });
        r = await runExpert(llm, c.question, c.profile ?? {}, await loadMaterials(db, hits));
      } catch (e) {
        tally.FAIL++;
        log(`${c.id} ERR  ${String((e as Error).message ?? e).slice(0, 160)}`);
        rows.push({ id: c.id, question: c.question, error: String(e) });
        if (o.out) writeFileSync(o.out, JSON.stringify(rows, null, 2));
        continue;
      }
      const text = norm(r.answer.answerRu);
      const exp = c.expected;
      const problems: string[] = [];
      const wantStatus: Record<string, string[]> = { answer: ["answered", "needs_info"], kb_gap: ["no_data"], out_of_scope: ["no_data", "out_of_scope"], needs_info: ["needs_info"] };
      if (wantStatus[exp.behavior] && !wantStatus[exp.behavior].includes(r.answer.status)) problems.push(`статус ${r.answer.status}, ожидали ${exp.behavior}`);
      for (const w of exp.must_include ?? []) if (!text.includes(norm(w))) problems.push(`нет «${w}»`);
      for (const w of exp.must_not ?? []) if (text.includes(norm(w))) problems.push(`есть запрещённое «${w}»`);
      if (r.droppedClaims.length) problems.push(`снято утверждений без цитаты: ${r.droppedClaims.length} (${r.droppedClaims.map((d) => d.text.slice(0, 50)).join(" | ")})`);
      if (r.unsupported.length) problems.push(`числа без опоры: ${r.unsupported.join(", ")}`);
      let verdict: unknown;
      let vtag = "";
      if (checkers.length && (r.answer.status === "answered" || r.answer.status === "needs_info")) {
        try {
          const p = await answerChecked(llm, checkers, c.question, c.profile ?? {}, r.materials, r);
          verdict = { final: p.status, revised: p.revised, finalRu: p.finalRu, verdicts: p.verdicts };
          const last = p.verdicts[p.verdicts.length - 1];
          vtag = ` | проверка: ${p.status}${p.revised ? " (после пересмотра)" : ""}, вердикты ${p.verdicts.map((v) => v.verdict).join("→")}${last && last.problems.length ? " (" + last.problems.map((x) => x.claim.slice(0, 40)).join(" | ") + ")" : ""}`;
        } catch (e) {
          vtag = ` | проверка ERR ${String((e as Error).message ?? e).slice(0, 80)}`;
        }
      }
      const ok = problems.length === 0;
      tally[ok ? "OK" : "FAIL"]++;
      log(`${c.id} ${ok ? "OK  " : "FAIL"} [${r.answer.status}] ${problems.join("; ")}${vtag}`);
      rows.push({ id: c.id, question: c.question, expected: exp, ok, problems, checker: verdict, answer: r.answer, dropped: r.droppedClaims, droppedMaterial: r.droppedClaims.map((d) => r.materials.find((m) => m.slug === d.slug)?.text ?? null), unsupported: r.unsupported, slugs: r.materials.map((m) => m.slug) });
      if (o.out) writeFileSync(o.out, JSON.stringify(rows, null, 2));
    }
    log(`\nитого: OK ${tally.OK}, FAIL ${tally.FAIL} из ${cases.length} (слова проверяются буквально, FAIL по словам нужно смотреть глазами в json)`);
    if (o.out) writeFileSync(o.out, JSON.stringify(rows, null, 2));
    await db.$disconnect();
  });

program
  .command("eval-checker")
  .description("прогнать checker.jsonl через проверяющего на нескольких моделях и сравнить")
  .requiredOption("--file <path>", "checker.jsonl")
  .option("--models <ids>", "id моделей через запятую; a+b = пара проверяющих (самый строгий вердикт)", "eu.anthropic.claude-opus-4-6-v1,eu.anthropic.claude-sonnet-4-6,eu.amazon.nova-pro-v1:0,nvidia.nemotron-super-3-120b,eu.anthropic.claude-haiku-4-5-20251001-v1:0")
  .option("--out <path>", "сохранить подробный результат в json")
  .action(async (o) => {
    const cases = readFileSync(o.file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const rank: Record<string, number> = { approve: 0, needs_caveat: 1, reject: 2 };
    const summary: string[] = [];
    const rows: unknown[] = [];
    for (const model of String(o.models).split(",").map((s) => s.trim()).filter(Boolean)) {
      const llms = model.split("+").map((m) => new BedrockLlm(m.trim()));
      const t = { exact: 0, missed: 0, falseAlarm: 0, swap: 0, err: 0 };
      log(`\n=== ${model}`);
      for (const c of cases) {
        try {
          const v = await runCheckers(llms, { answerRu: c.answer, evidence: c.evidence.map((e: any) => ({ slug: e.slug, jurisdiction: e.jurisdiction, facts: e.facts, yearKnown: e.year_known })) });
          const exp = c.expected.verdict as string;
          let tag = "OK  ";
          if (v.verdict === exp) t.exact++;
          else if (exp !== "approve" && v.verdict === "approve") (t.missed++, (tag = "MISS"));
          else if (exp === "approve") (t.falseAlarm++, (tag = "FALS"));
          else (t.swap++, (tag = "SWAP"));
          log(`${c.id} ${tag} ожидали ${exp}/${c.expected.issue}, получили ${v.verdict}/${v.issue}`);
          rows.push({ model, id: c.id, expected: c.expected, got: v });
        } catch (e) {
          t.err++;
          log(`${c.id} ERR  ${String((e as Error).message ?? e).slice(0, 120)}`);
          rows.push({ model, id: c.id, error: String(e) });
        }
        if (o.out) writeFileSync(o.out, JSON.stringify(rows, null, 2));
      }
      summary.push(`${model.padEnd(46)} точно ${t.exact}/${cases.length}  ПРОПУЩЕНО ОШИБОК ${t.missed}  ложных отказов ${t.falseAlarm}  reject<->caveat ${t.swap}  сбоев ${t.err}`);
    }
    log("\n=== ИТОГ (главное: пропущенные ошибки, потом ложные отказы)");
    for (const s of summary) log(s);
  });

program.parseAsync().catch((e) => {
  console.error(e);
  process.exit(1);
});
