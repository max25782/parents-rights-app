import { detectKind, normalize } from "../normalize";
import { PoliteFetcher } from "./fetcher";
import { RobotsCache } from "./robots";

export interface PreflightRow {
  url: string;
  robotsAllowed: boolean;
  crawlDelaySec?: number;
  status: string; // ok / gone / blocked / error / not-modified
  httpStatus?: number;
  finalUrl?: string;
  /** редирект на другой хост: краулер такую страницу не примет */
  crossHostRedirect: boolean;
  contentType?: string;
  bytes?: number;
  title?: string | null;
  textChars?: number;
  sections?: number;
  links?: number;
  /** мало текста при большом HTML: страница, скорее всего, рисуется скриптами (нужен renderJs) */
  looksJsRendered: boolean;
  note?: string;
}

export interface RobotsReport {
  origin: string;
  status: number | "error";
  /** первые строки robots.txt как есть: можно показать и обсудить */
  head: string[];
}

/** Что увидит краулер на этих адресах. Ничего не пишет в базу. */
export async function preflight(
  urls: string[],
  userAgent: string,
  opts: { minIntervalMs?: number } = {},
): Promise<{ robots: RobotsReport[]; rows: PreflightRow[] }> {
  const fetcher = new PoliteFetcher({ userAgent, minIntervalMs: opts.minIntervalMs ?? 1500, retries: 1 });
  const robots = new RobotsCache((u) => fetcher.fetchText(u), userAgent);

  const reports: RobotsReport[] = [];
  for (const origin of [...new Set(urls.map((u) => new URL(u).origin))]) {
    try {
      const r = await fetcher.fetchText(`${origin}/robots.txt`);
      reports.push({ origin, status: r.status, head: r.body.split(/\r?\n/).slice(0, 60) });
    } catch {
      reports.push({ origin, status: "error", head: [] });
    }
  }

  const rows: PreflightRow[] = [];
  for (const url of urls) {
    const allowed = await robots.allowed(url);
    const delay = await robots.crawlDelayMs(url);
    const row: PreflightRow = {
      url,
      robotsAllowed: allowed,
      crawlDelaySec: delay ? delay / 1000 : undefined,
      status: "skipped",
      crossHostRedirect: false,
      looksJsRendered: false,
    };
    if (!allowed) {
      row.note = "robots.txt запрещает этот адрес";
      rows.push(row);
      continue;
    }
    const res = await fetcher.fetch(url);
    row.status = res.kind;
    row.httpStatus = res.status;
    if (res.kind === "ok") {
      row.finalUrl = res.finalUrl;
      row.contentType = res.contentType;
      row.bytes = res.body.length;
      const kind = detectKind(res.contentType, res.finalUrl);
      const doc = kind === "unsupported" ? null : await normalize(kind, res.body, res.finalUrl).catch(() => null);
      if (doc) {
        row.title = doc.title;
        row.textChars = doc.text.length;
        row.sections = doc.sections.length;
        row.links = doc.links.length;
        row.looksJsRendered = kind === "html" && doc.text.length < 400 && res.body.length > 5000;
        if (doc.needsOcr) row.note = "скан: нужен OCR";
      } else row.note = "тип не поддерживается или не разобрался";
    } else if (res.kind === "blocked") {
      // fetcher отдаёт blocked и на 401/403, и на редирект на другой хост (тогда status = 200)
      row.crossHostRedirect = res.status === 200;
      row.note = res.status === 200 ? "редирект на другой хост" : `доступ закрыт (${res.status})`;
    } else if (res.kind === "error") row.note = res.message;
    rows.push(row);
  }
  return { robots: reports, rows };
}

export function formatPreflight(result: { robots: RobotsReport[]; rows: PreflightRow[] }): string {
  const out: string[] = [];
  for (const r of result.robots) {
    out.push(`── robots.txt ${r.origin}  (HTTP ${r.status})`);
    out.push(...(r.head.length ? r.head.map((l) => `   ${l}`) : ["   (нет данных)"]));
    out.push("");
  }
  out.push("── адреса");
  for (const r of result.rows) {
    const flags = [
      r.robotsAllowed ? "robots:ok" : "robots:ЗАПРЕТ",
      r.looksJsRendered ? "ПОХОЖЕ НА JS-страницу (нужен renderJs)" : "",
      r.crossHostRedirect ? "РЕДИРЕКТ НА ДРУГОЙ ХОСТ" : "",
      r.crawlDelaySec ? `crawl-delay ${r.crawlDelaySec}s` : "",
    ].filter(Boolean);
    out.push(`${r.status.toUpperCase().padEnd(8)} ${r.httpStatus ?? ""}  ${r.url}`);
    out.push(`         ${flags.join("  ")}`);
    if (r.finalUrl && r.finalUrl !== r.url) out.push(`         → ${r.finalUrl}`);
    if (r.textChars !== undefined) out.push(`         «${r.title ?? ""}»  текст ${r.textChars} симв., секций ${r.sections}, ссылок ${r.links}, ${r.contentType}`);
    if (r.note) out.push(`         ${r.note}`);
  }
  return out.join("\n");
}
