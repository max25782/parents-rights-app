import { afterAll, describe, expect, it } from "vitest";
import { formatPreflight, preflight } from "../src/crawl/preflight";
import { startSite } from "./helpers";

describe("preflight", async () => {
  const site = await startSite();
  afterAll(() => site.close());

  it("показывает robots.txt, разрешённые и запрещённые адреса", async () => {
    const r = await preflight([`${site.base}/benefits/`, `${site.base}/private/secret`], "TestBot/1", { minIntervalMs: 0 });
    expect(r.robots[0].head.join("\n")).toContain("Disallow: /private/");
    const ok = r.rows.find((x) => x.url.endsWith("/benefits/"))!;
    expect(ok).toMatchObject({ robotsAllowed: true, status: "ok", looksJsRendered: false });
    expect(ok.textChars).toBeGreaterThan(50);
    const denied = r.rows.find((x) => x.url.endsWith("/private/secret"))!;
    expect(denied).toMatchObject({ robotsAllowed: false, status: "skipped" });
    expect(formatPreflight(r)).toContain("robots:ЗАПРЕТ");
  });

  it("узнаёт страницу, которая почти без текста (признак JS)", async () => {
    site.setHtml("/spa", `<html><head><title>app</title></head><body><div id="root"></div>${"<script>1</script>".repeat(400)}</body></html>`);
    const r = await preflight([`${site.base}/spa`], "TestBot/1", { minIntervalMs: 0 });
    expect(r.rows[0].looksJsRendered).toBe(true);
  });
});
