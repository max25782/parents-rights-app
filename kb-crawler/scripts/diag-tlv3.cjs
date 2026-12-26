const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CRAWLER_CHROME_PATH });
  const ctx = await b.newContext({ locale: 'he-IL' });
  const p = await ctx.newPage();
  let tables = '';
  p.on('response', async r => { if (r.url().includes('TlvList.svc/GetTables')) { try { tables = await r.text(); } catch (e) { tables = 'ошибка чтения: ' + e; } } });
  await p.goto(process.argv[2], { waitUntil: 'domcontentloaded', timeout: 45000 });
  await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await p.waitForTimeout(3000);
  console.log('=== GetTables: длина', tables.length, '===');
  console.log(tables.slice(0, 2500));
  console.log('=== клик по строке «מקבלי הבטחת הכנסה» ===');
  const before = await p.evaluate(() => document.body.innerText);
  await p.locator('a.row-message-link', { hasText: 'מקבלי הבטחת הכנסה' }).first().click();
  await p.waitForTimeout(1500);
  const after = await p.evaluate(() => document.body.innerText);
  console.log('длина до/после:', before.length, after.length);
  const dlg = await p.evaluate(() => {
    const els = [...document.querySelectorAll('[role=dialog], .modal, .popup, .ui-dialog, [class*=message], [class*=popup], [class*=modal]')].filter(e => e.getBoundingClientRect().width > 0);
    return els.slice(0, 4).map(e => e.tagName + ' class="' + e.className + '" role=' + e.getAttribute('role') + '\n' + e.innerText.slice(0, 1800));
  });
  console.log(dlg.join('\n-----\n') || '(диалог не найден)');
  await b.close();
})();
