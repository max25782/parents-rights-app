const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CRAWLER_CHROME_PATH });
  const ctx = await b.newContext({ locale: 'he-IL' });
  for (const url of process.argv.slice(2)) {
    const p = await ctx.newPage();
    try {
      const r = await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await p.waitForTimeout(10000);
      const t = await p.evaluate(() => document.body.innerText);
      console.log('\n###', r && r.status(), decodeURI(url).slice(0, 70), '| длина текста:', t.length, '\n', t.slice(0, 800));
    } catch (e) { console.log('\n### ОШИБКА', e.message.slice(0, 200)); }
    await p.close();
  }
  await b.close();
})();
