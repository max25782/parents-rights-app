const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CRAWLER_CHROME_PATH });
  const ctx = await b.newContext({ locale: 'he-IL', userAgent: 'ParentsRightsResearchBot/0.1 (non-commercial research; contact: max25781@gmail.com)' });
  const p = await ctx.newPage();
  const calls = [];
  p.on('response', r => { const t = r.request().resourceType(); if (t === 'xhr' || t === 'fetch') calls.push(r.status() + ' ' + r.url().slice(0, 200)); });
  await p.goto(process.argv[2], { waitUntil: 'networkidle', timeout: 60000 });
  await p.waitForTimeout(4000);
  console.log('--- XHR/fetch ---'); console.log(calls.join('\n') || '(нет)');
  const info = await p.evaluate(() => ({
    tabs: [...document.querySelectorAll('[role=tab], .nav-tabs a, .tab')].map(e => e.innerText.trim()).filter(Boolean).slice(0, 20),
    rows: document.querySelectorAll('table tr, [role=row]').length,
    templ: document.body.innerText.includes('{{'),
  }));
  console.log('--- DOM ---', JSON.stringify(info));
  const txt = await p.evaluate(() => document.body.innerText);
  console.log('--- текст после скидок (символы 700-3200) ---'); console.log(txt.slice(700, 3200));
  await b.close();
})();
