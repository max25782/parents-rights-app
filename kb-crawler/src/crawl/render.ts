/** Рендер страниц с JS (gov.il и подобные). Playwright подключается по требованию. */
export interface Renderer {
  render(url: string): Promise<{ status: number; html: string }>;
  close(): Promise<void>;
}

export async function createPlaywrightRenderer(userAgent: string): Promise<Renderer> {
  const modName = "playwright";
  let pw: any;
  try {
    pw = await import(modName);
  } catch {
    throw new Error("Для источников с renderJs нужен пакет playwright: npm i playwright");
  }
  const exe = process.env.CRAWLER_CHROME_PATH;
  const browser = await pw.chromium.launch(exe ? { executablePath: exe } : {});
  const context = await browser.newContext({ userAgent, locale: "he-IL" });

  return {
    async render(url) {
      const page = await context.newPage();
      try {
        const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
        await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
        // Раскрыть свёрнутые строки таблиц (Тель-Авив и подобные): без клика их текста нет в DOM.
        // После клика подпись кнопки меняется на «סגירת…», поэтому всегда берём первую из ещё закрытых.
        const closed = page.locator('button:visible:has-text("פתיחת מידע נוסף"), [aria-label^="פתיחת מידע נוסף"]:visible');
        for (let i = 0; i < 200 && (await closed.count()) > 0; i++) {
          try {
            await closed.first().click({ timeout: 1_500 });
          } catch {
            break;
          }
        }
        await page.waitForTimeout(400);
        return { status: res?.status() ?? 0, html: await page.content() };
      } finally {
        await page.close();
      }
    },
    async close() {
      await browser.close();
    },
  };
}
