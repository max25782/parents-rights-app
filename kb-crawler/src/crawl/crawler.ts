import type { Db } from "../db";
import type { Source } from "../generated/prisma/client";
import type { BlobStore } from "../blob/blobstore";
import { detectKind, normalize, sha256 } from "../normalize";
import type { FetchResult, PoliteFetcher } from "./fetcher";
import type { Renderer } from "./render";
import type { RobotsCache } from "./robots";

export interface CrawlDeps {
  db: Db;
  fetcher: PoliteFetcher;
  robots: RobotsCache;
  blob: BlobStore;
  renderer?: Renderer;
  log?: (msg: string) => void;
}

export interface CrawlStats {
  visited: number;
  changed: number;
  unchanged: number;
  gone: number;
  blocked: number;
  errors: number;
  robotsDenied: number;
  skipped: number;
}

export function canon(url: string): string {
  const u = new URL(url);
  u.hash = "";
  return u.toString();
}

/** Какие источники можно обходить. Непроверенные (needsCuration) пропускаем, пока не разрешено явно. */
export async function selectSources(
  db: Db,
  opts: { slug?: string; wave?: number; includeUncurated?: boolean },
): Promise<{ run: Source[]; skipped: Source[] }> {
  const all = await db.source.findMany({
    where: { active: true, ...(opts.slug ? { slug: opts.slug } : {}), ...(opts.wave ? { wave: opts.wave } : {}) },
    orderBy: [{ wave: "asc" }, { slug: "asc" }],
  });
  const run: Source[] = [];
  const skipped: Source[] = [];
  for (const s of all) {
    const ok = s.robotsOk !== false && (!s.needsCuration || opts.includeUncurated);
    (ok ? run : skipped).push(s);
  }
  return { run, skipped };
}

export async function crawlSource(deps: CrawlDeps, source: Source): Promise<CrawlStats> {
  const { db, fetcher, robots, blob, renderer } = deps;
  const log = deps.log ?? (() => {});
  const stats: CrawlStats = { visited: 0, changed: 0, unchanged: 0, gone: 0, blocked: 0, errors: 0, robotsDenied: 0, skipped: 0 };

  const inScope = (url: string) => source.allowPrefixes.some((p) => url.startsWith(p));
  const queue = source.entryUrls.map((u) => ({ url: canon(u), depth: 0 }));
  const seen = new Set<string>();

  while (queue.length && stats.visited < source.maxPages) {
    const { url, depth } = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);
    stats.visited++;

    if (!(await robots.allowed(url))) {
      stats.robotsDenied++;
      log(`  robots.txt запрещает: ${url}`);
      continue;
    }
    const delay = await robots.crawlDelayMs(url);
    if (delay) fetcher.setHostInterval(new URL(url).host, delay);

    const page = await db.page.upsert({
      where: { sourceId_url: { sourceId: source.id, url } },
      create: { sourceId: source.id, url },
      update: { lastSeenAt: new Date() },
    });

    const isPdf = /\.pdf(\?|$)/i.test(url);
    let res: FetchResult;
    if (source.renderJs && renderer && !isPdf) {
      await fetcher.waitSlot(new URL(url).host);
      try {
        const r = await renderer.render(url);
        res =
          r.status === 404 || r.status === 410
            ? { kind: "gone", status: r.status }
            : r.status >= 400
              ? { kind: "error", status: r.status, message: `HTTP ${r.status}` }
              : { kind: "ok", status: r.status, finalUrl: url, contentType: "text/html", body: Buffer.from(r.html, "utf8") };
      } catch (e) {
        res = { kind: "error", status: 0, message: e instanceof Error ? e.message : String(e) };
      }
    } else {
      res = await fetcher.fetch(url, page.currentDocId ? { etag: page.etag, lastModified: page.lastModified } : {});
    }

    let links: string[] = [];

    if (res.kind === "not-modified") {
      stats.unchanged++;
      const cur = page.currentDocId ? await db.rawDocument.findUnique({ where: { id: page.currentDocId } }) : null;
      links = cur?.links ?? [];
    } else if (res.kind === "gone") {
      stats.gone++;
      await db.page.update({ where: { id: page.id }, data: { status: "GONE" } });
    } else if (res.kind === "blocked") {
      stats.blocked++;
      await db.page.update({ where: { id: page.id }, data: { status: "BLOCKED" } });
      log(`  доступ закрыт (${res.status}): ${url}`);
    } else if (res.kind === "error") {
      stats.errors++;
      await db.page.update({
        where: { id: page.id },
        data: { status: "ERROR", errorCount: { increment: 1 }, lastError: res.message },
      });
      log(`  ошибка: ${url}: ${res.message}`);
    } else {
      const kind = detectKind(res.contentType, res.finalUrl);
      const doc = kind === "unsupported" ? null : await normalize(kind, res.body, res.finalUrl).catch((e) => {
        log(`  не удалось разобрать ${url}: ${e instanceof Error ? e.message : e}`);
        return null;
      });

      if (!doc || doc.sections.length === 0) {
        stats.skipped++;
      } else {
        links = doc.links;
        const hash = sha256(doc.text);
        const current = page.currentDocId ? await db.rawDocument.findUnique({ where: { id: page.currentDocId } }) : null;
        const pageMeta = { etag: res.etag ?? null, lastModified: res.lastModified ?? null, status: "OK" as const, errorCount: 0, lastError: null };

        if (current && current.contentHash === hash) {
          stats.unchanged++;
          await db.page.update({ where: { id: page.id }, data: pageMeta });
        } else {
          let docId: string;
          const existing = await db.rawDocument.findUnique({
            where: { sourceId_url_contentHash: { sourceId: source.id, url, contentHash: hash } },
          });
          if (existing) {
            docId = existing.id; // страница вернулась к старому тексту
          } else {
            const ext = kind === "pdf" ? "pdf" : "html";
            const blobKey = `kb-raw/${source.slug}/${sha256(url).slice(0, 16)}/${Date.now()}.${ext}`;
            await blob.put(blobKey, res.body, res.contentType);
            const created = await db.rawDocument.create({
              data: {
                sourceId: source.id,
                url,
                contentType: res.contentType,
                contentHash: hash,
                blobKey,
                title: doc.title,
                text: doc.text,
                sections: doc.sections as unknown as object,
                needsOcr: doc.needsOcr,
                links: doc.links,
              },
            });
            docId = created.id;
          }
          stats.changed++;
          await db.page.update({ where: { id: page.id }, data: { ...pageMeta, currentDocId: docId, lastChangedAt: new Date() } });
        }
      }
    }

    if (depth < source.maxDepth) {
      for (const l of links) {
        let c: string;
        try {
          c = canon(l);
        } catch {
          continue;
        }
        if (!seen.has(c) && inScope(c)) queue.push({ url: c, depth: depth + 1 });
      }
    }
  }

  await db.source.update({ where: { id: source.id }, data: { lastCrawledAt: new Date() } });
  return stats;
}
