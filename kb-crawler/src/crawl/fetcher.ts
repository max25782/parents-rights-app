export type FetchResult =
  | { kind: "ok"; status: number; finalUrl: string; contentType: string; etag?: string; lastModified?: string; body: Buffer }
  | { kind: "not-modified"; status: 304 }
  | { kind: "gone"; status: number }
  | { kind: "blocked"; status: number }
  | { kind: "error"; status: number; message: string };

export interface FetcherOptions {
  userAgent: string;
  /** минимальная пауза между запросами к одному хосту */
  minIntervalMs?: number;
  timeoutMs?: number;
  maxBytes?: number;
  retries?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Вежливый загрузчик: пауза на хост, условные запросы, повторы с паузой, лимит размера. */
export class PoliteFetcher {
  private nextSlot = new Map<string, number>();
  private opts: Required<FetcherOptions>;

  constructor(opts: FetcherOptions) {
    this.opts = { minIntervalMs: 2500, timeoutMs: 30_000, maxBytes: 25 * 1024 * 1024, retries: 2, ...opts };
  }

  /** Увеличить паузу для хоста (например, по Crawl-delay из robots.txt). */
  private hostInterval = new Map<string, number>();
  setHostInterval(host: string, ms: number) {
    this.hostInterval.set(host, Math.max(ms, this.opts.minIntervalMs));
  }

  async waitSlot(host: string) {
    const interval = this.hostInterval.get(host) ?? this.opts.minIntervalMs;
    const now = Date.now();
    const at = Math.max(now, this.nextSlot.get(host) ?? 0);
    this.nextSlot.set(host, at + interval); // резервируем слот синхронно, гонок нет
    if (at > now) await sleep(at - now);
  }

  async fetchText(url: string): Promise<{ status: number; body: string }> {
    await this.waitSlot(new URL(url).host);
    const res = await fetch(url, {
      headers: { "user-agent": this.opts.userAgent },
      signal: AbortSignal.timeout(this.opts.timeoutMs),
    });
    return { status: res.status, body: await res.text() };
  }

  async fetch(url: string, cond: { etag?: string | null; lastModified?: string | null } = {}): Promise<FetchResult> {
    const host = new URL(url).host;
    let lastError = "";

    for (let attempt = 0; attempt <= this.opts.retries; attempt++) {
      await this.waitSlot(host);
      try {
        const headers: Record<string, string> = {
          "user-agent": this.opts.userAgent,
          accept: "text/html,application/pdf;q=0.9,*/*;q=0.5",
          "accept-language": "he,en;q=0.8",
        };
        if (cond.etag) headers["if-none-match"] = cond.etag;
        if (cond.lastModified) headers["if-modified-since"] = cond.lastModified;

        const res = await fetch(url, {
          headers,
          redirect: "follow",
          signal: AbortSignal.timeout(this.opts.timeoutMs),
        });

        if (res.status === 304) return { kind: "not-modified", status: 304 };
        if (res.status === 404 || res.status === 410) return { kind: "gone", status: res.status };
        if (res.status === 401 || res.status === 403) return { kind: "blocked", status: res.status };

        if (res.status === 429 || res.status >= 500) {
          lastError = `HTTP ${res.status}`;
          const retryAfter = Number(res.headers.get("retry-after"));
          const backoff = retryAfter > 0 ? retryAfter * 1000 : 2 ** attempt * 5000;
          if (attempt < this.opts.retries) await sleep(backoff);
          continue;
        }
        if (!res.ok) return { kind: "error", status: res.status, message: `HTTP ${res.status}` };

        // редиректы на другой хост не принимаем: это уже не тот источник, который мы проверяли
        if (new URL(res.url).host !== host) {
          return { kind: "blocked", status: res.status };
        }

        const declared = Number(res.headers.get("content-length"));
        if (declared > this.opts.maxBytes) return { kind: "error", status: res.status, message: "слишком большой файл" };
        const body = Buffer.from(await res.arrayBuffer());
        if (body.length > this.opts.maxBytes) return { kind: "error", status: res.status, message: "слишком большой файл" };

        return {
          kind: "ok",
          status: res.status,
          finalUrl: res.url,
          contentType: res.headers.get("content-type") ?? "application/octet-stream",
          etag: res.headers.get("etag") ?? undefined,
          lastModified: res.headers.get("last-modified") ?? undefined,
          body,
        };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (attempt < this.opts.retries) await sleep(2 ** attempt * 3000);
      }
    }
    return { kind: "error", status: 0, message: lastError || "неизвестная ошибка" };
  }
}
