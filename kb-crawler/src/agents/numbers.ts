/** «6 371», «6,371», «3 820» → 6371, 3820: разделители тысяч убираем. */
function joinThousands(s: string): string {
  return s.replace(/\d{1,3}(?:[  ,]\d{3})+(?!\d)/g, (m) => m.replace(/[  ,]/g, ""));
}

const norm = (s: string) => s.replace(",", ".");

/** Из ISO-дат (2026-11-28) делаем привычные формы: 28.11, 28.11.2026, 28.11.26 — так их пишет модель. */
function dateForms(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(/(\d{4})-(\d{2})-(\d{2})/g)) {
    const [, y, mo, d] = m;
    for (const dd of [d, String(+d)]) for (const mm of [mo, String(+mo)]) out.push(`${dd}.${mm}`);
    out.push(y, String(+d), String(+mo));
  }
  return out;
}

const NUM = /(\d+(?:[.,]\d+)?)\s*(%|₪|шек|кв|дн|мес|лет)?/g;

/**
 * Числа из ответа, которых нет ни в одном из источников (материалы, вопрос, профиль). Ловит выводы «от себя»:
 * сложили (33%+33%=66%), округлили, вспомнили из другого города. Числа без единицы короче трёх цифр
 * («2 ребёнка», «31 марта») не проверяем: слишком много обычных слов.
 */
export function numbersMissingFrom(answerRu: string, sources: string[]): string[] {
  const have = new Set<string>();
  for (const raw of sources) {
    for (const t of [raw, joinThousands(raw)]) {
      for (const m of t.matchAll(/\d+(?:[.,]\d+)?/g)) have.add(norm(m[0]));
    }
    for (const f of dateForms(raw)) have.add(f);
  }
  const out = new Set<string>();
  for (const m of joinThousands(answerRu).matchAll(NUM)) {
    const n = norm(m[1]);
    if (m[2] === undefined && n.length < 3) continue;
    if (!have.has(n)) out.add(m[0].trim());
  }
  return [...out];
}
