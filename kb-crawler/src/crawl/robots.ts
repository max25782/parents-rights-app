import robotsParser from "robots-parser";

type RobotsFetch = (url: string) => Promise<{ status: number; body: string }>;

/**
 * robots.txt с кэшем по origin.
 * 404 на robots.txt = ограничений нет. Любая другая ошибка = не ходим (осторожный вариант).
 */
export class RobotsCache {
  private cache = new Map<string, ReturnType<typeof robotsParser> | "allow-all" | "deny-all">();

  constructor(
    private fetchText: RobotsFetch,
    private userAgent: string,
  ) {}

  private async load(origin: string) {
    const hit = this.cache.get(origin);
    if (hit) return hit;
    const robotsUrl = `${origin}/robots.txt`;
    let entry: ReturnType<typeof robotsParser> | "allow-all" | "deny-all";
    try {
      const { status, body } = await this.fetchText(robotsUrl);
      if (status === 404 || status === 410) entry = "allow-all";
      else if (status >= 200 && status < 300) entry = robotsParser(robotsUrl, body);
      else entry = "deny-all";
    } catch {
      entry = "deny-all";
    }
    this.cache.set(origin, entry);
    return entry;
  }

  async allowed(url: string): Promise<boolean> {
    const entry = await this.load(new URL(url).origin);
    if (entry === "allow-all") return true;
    if (entry === "deny-all") return false;
    return entry.isAllowed(url, this.userAgent) !== false;
  }

  /** Crawl-delay из robots.txt в миллисекундах (если указан). */
  async crawlDelayMs(url: string): Promise<number | undefined> {
    const entry = await this.load(new URL(url).origin);
    if (typeof entry === "string") return undefined;
    const delay = entry.getCrawlDelay(this.userAgent);
    return delay ? delay * 1000 : undefined;
  }
}
