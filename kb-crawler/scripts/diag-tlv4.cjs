const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CRAWLER_CHROME_PATH });
  const ctx = await b.newContext({ locale: 'he-IL' });
  const p = await ctx.newPage();
  let tables = '';
  p.on('response', async r => { if (r.url().includes('TlvList.svc/GetTables')) { try { tables = await r.text(); } catch (e) {} } });
  await p.goto(process.argv[2], { waitUntil: 'domcontentloaded', timeout: 45000 });
  await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await p.waitForTimeout(3000);
  try {
    const j = JSON.parse(tables);
    console.log('=== все скидки (ID | название | тема) ===');
    for (const it of j.items) { const f = n => (it.Fields.find(x => x.InternalName === n) || {}).Value; console.log(f('ID') + ' | ' + f('LinkTitle') + ' | ' + f('DiscountField')); }
  } catch (e) { console.log('JSON не разобран:', e.message); }
  const start = p.url();
  await p.locator('a.row-message-link', { hasText: 'מקבלי הבטחת הכנסה' }).first().click();
  await p.waitForTimeout(2500);
  console.log('=== URL до клика ===\n' + start + '\n=== URL после клика ===\n' + p.url());
  console.log('ссылки на странице деталей с ID/Discount:');
  console.log((await p.evaluate(() => [...document.querySelectorAll('a[href]')].map(a => a.href).filter(h => /ID=|discount|Discount|Message|#/i.test(h)).slice(0, 10))).join('\n') || '(нет)');
  await b.close();
})();
