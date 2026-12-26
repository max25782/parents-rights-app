import type { Db } from "../db";

export interface StaleItem {
  slug: string;
  nameHe: string;
  jurisdiction: string;
  ageDays: number;
  reasons: string[];
}

/**
 * Льготы, которым пора на перепроверку: давно не забирали страницы или сумма относится к прошлому году.
 * Ничего не меняет, только показывает список.
 */
export async function staleBenefits(db: Db, opts: { days?: number; now?: Date } = {}): Promise<StaleItem[]> {
  const days = opts.days ?? 45;
  const now = opts.now ?? new Date();
  const benefits = await db.benefit.findMany({ include: { versions: { orderBy: { version: "desc" }, take: 1 } } });
  const out: StaleItem[] = [];
  for (const b of benefits) {
    const v = b.versions[0];
    if (!v) continue;
    const data = v.data as unknown as { checkedAt?: string; amounts?: { label: string; asOf?: string }[] };
    const checked = data.checkedAt ? new Date(data.checkedAt) : v.approvedAt;
    const ageDays = Math.floor((now.getTime() - checked.getTime()) / 86_400_000);
    const reasons: string[] = [];
    if (ageDays > days) reasons.push(`страницы не перепроверялись ${ageDays} дн.`);
    for (const a of data.amounts ?? []) {
      const years = (a.asOf ?? "").match(/20\d{2}/g)?.map(Number);
      if (years?.length && Math.max(...years) < now.getFullYear()) reasons.push(`«${a.label}»: сумма на ${a.asOf}`);
    }
    if (reasons.length) out.push({ slug: b.slug, nameHe: b.nameHe, jurisdiction: b.jurisdiction, ageDays, reasons });
  }
  return out.sort((x, y) => y.ageDays - x.ageDays);
}
