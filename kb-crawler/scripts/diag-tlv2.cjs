const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CRAWLER_CHROME_PATH });
  const ctx = await b.newContext({ locale: 'he-IL' });
  const p = await ctx.newPage();
  await p.goto(process.argv[2], { waitUntil: 'domcontentloaded', timeout: 45000 });
  await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await p.waitForTimeout(3000);
  const q1 = p.locator('button:visible:has-text("פתיחת מידע נוסף"), [aria-label^="פתיחת מידע נוסף"]:visible');
  console.log('селектор патча, совпадений:', await q1.count());
  const info = await p.evaluate(() => {
    const out = [];
    for (const e of document.querySelectorAll('*')) {
      const own = [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join(' ');
      if (own.includes('מידע נוסף') || (e.getAttribute('aria-label') || '').includes('מידע נוסף')) {
        const r = e.getBoundingClientRect();
        out.push(e.tagName + ' class="' + (e.className || '') + '" aria-label="' + (e.getAttribute('aria-label') || '') + '" visible=' + (r.width > 0 && r.height > 0) + ' text="' + own.slice(0, 50) + '"');
      }
    }
    const row = [...document.querySelectorAll('table tr, [role=row]')].find(r => r.innerText.includes('מקבלי הבטחת הכנסה'));
    return { cands: out.slice(0, 8), rowHtml: row ? row.outerHTML.slice(0, 1500) : '(строка не найдена)' };
  });
  console.log(info.cands.join('\n') || '(нет элементов с «מידע נוסף»)');
  console.log('--- HTML строки «מקבלי הבטחת הכנסה» ---'); console.log(info.rowHtml);
  await b.close();
})();
