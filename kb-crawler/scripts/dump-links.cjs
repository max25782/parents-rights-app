const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CRAWLER_CHROME_PATH });
  const p = await (await b.newContext({ locale: 'he-IL' })).newPage();
  await p.goto(process.argv[2], { waitUntil: 'domcontentloaded', timeout: 90000 });
  await p.waitForTimeout(8000);
  const rows = await p.evaluate(() => [...document.querySelectorAll('a[href]')]
    .map(a => [a.innerText.trim().replace(/\s+/g, ' '), a.href])
    .filter(([t, h]) => t && t.length < 90 && h.startsWith('https://www.karneishomron.co.il/') && !h.includes('#')));
  const seen = new Set();
  for (const [t, h] of rows) { if (seen.has(h)) continue; seen.add(h); console.log(t + '  =>  ' + decodeURI(h)); }
  await b.close();
})();
