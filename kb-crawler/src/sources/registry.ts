import type { Db } from "../db";

export interface SourceDef {
  slug: string;
  name: string;
  authority: string;
  topic: string;
  wave: 1 | 2 | 3;
  jurisdiction?: string;
  trustLevel?: "LAW" | "OFFICIAL" | "SECONDARY";
  entryUrls: string[];
  allowPrefixes: string[];
  maxDepth?: number;
  maxPages?: number;
  renderJs?: boolean;
}

/**
 * Реестр источников, все три волны.
 *
 * ВАЖНО: адреса ниже это точки входа по доменам, а не проверенные списки страниц.
 * Каждый источник создаётся с needsCuration = true. Пока человек не проверил robots.txt,
 * условия использования и не сузил allowPrefixes до нужных разделов, краулер его пропускает.
 * gov.il в основном рисуется скриптами, поэтому для него включён renderJs.
 */
export const SOURCES: SourceDef[] = [
  // ───── Волна 1: дети, здоровье, образование, карта прав ─────
  { slug: "btl", name: "Битуах Леуми", authority: "btl", topic: "children-benefits", wave: 1,
    entryUrls: ["https://www.btl.gov.il/"], allowPrefixes: ["https://www.btl.gov.il/"], maxDepth: 3, maxPages: 400 },
  // ЛИЦЕНЗИЯ: CC BY-NC-SA 2.5 IL (некоммерческая, share-alike). Не загружать в КБ без разрешения/юриста; только для поиска ссылок на первоисточники.
  { slug: "kolzchut", name: "Коль-Зхут (карта прав)", authority: "ngo", topic: "rights-map", wave: 1, trustLevel: "SECONDARY",
    entryUrls: ["https://www.kolzchut.org.il/he/"], allowPrefixes: ["https://www.kolzchut.org.il/he/"], maxDepth: 2, maxPages: 400 },
  { slug: "moe", name: "Минпросвещения", authority: "moe", topic: "education", wave: 1, renderJs: true,
    entryUrls: ["https://www.gov.il/he/departments/ministry_of_education"], allowPrefixes: ["https://www.gov.il/he/departments/ministry_of_education"] },
  { slug: "moh", name: "Минздрав", authority: "moh", topic: "health", wave: 1, renderJs: true,
    entryUrls: ["https://www.gov.il/he/departments/ministry_of_health"], allowPrefixes: ["https://www.gov.il/he/departments/ministry_of_health"] },
  { slug: "welfare", name: "Минсоцобеспечения", authority: "welfare", topic: "disability-services", wave: 1, renderJs: true,
    entryUrls: ["https://www.gov.il/he/departments/ministry_of_welfare_and_social_affairs"], allowPrefixes: ["https://www.gov.il/he/departments/ministry_of_welfare_and_social_affairs"] },
  { slug: "clalit", name: "Клалит", authority: "kupat-holim", topic: "health", wave: 1,
    entryUrls: ["https://www.clalit.co.il/"], allowPrefixes: ["https://www.clalit.co.il/"] },
  { slug: "maccabi", name: "Маккаби", authority: "kupat-holim", topic: "health", wave: 1,
    entryUrls: ["https://www.maccabi4u.co.il/"], allowPrefixes: ["https://www.maccabi4u.co.il/"] },
  { slug: "meuhedet", name: "Меухедет", authority: "kupat-holim", topic: "health", wave: 1,
    entryUrls: ["https://www.meuhedet.co.il/"], allowPrefixes: ["https://www.meuhedet.co.il/"] },
  { slug: "leumit", name: "Леумит", authority: "kupat-holim", topic: "health", wave: 1,
    entryUrls: ["https://www.leumit.co.il/"], allowPrefixes: ["https://www.leumit.co.il/"] },

  // ───── Волна 2: налоги, транспорт, жильё, арнона по крупным городам ─────
  { slug: "tax", name: "Налоговое управление", authority: "tax", topic: "tax", wave: 2, renderJs: true,
    entryUrls: ["https://www.gov.il/he/departments/israel_tax_authority"], allowPrefixes: ["https://www.gov.il/he/departments/israel_tax_authority"] },
  { slug: "transport", name: "Минтранс", authority: "transport", topic: "transport", wave: 2, renderJs: true,
    entryUrls: ["https://www.gov.il/he/departments/ministry_of_transport_and_road_safety"], allowPrefixes: ["https://www.gov.il/he/departments/ministry_of_transport_and_road_safety"] },
  { slug: "housing", name: "Минстрой и жильё", authority: "housing", topic: "housing", wave: 2, renderJs: true,
    entryUrls: ["https://www.gov.il/he/departments/ministry_of_construction_and_housing"], allowPrefixes: ["https://www.gov.il/he/departments/ministry_of_construction_and_housing"] },
  { slug: "muni-jerusalem", name: "Иерусалим (арнона и льготы)", authority: "municipality", topic: "arnona", wave: 2, jurisdiction: "jerusalem",
    entryUrls: ["https://www.jerusalem.muni.il/"], allowPrefixes: ["https://www.jerusalem.muni.il/"], maxDepth: 2 },
  { slug: "muni-telaviv", name: "Тель-Авив (арнона и льготы)", authority: "municipality", topic: "arnona", wave: 2, jurisdiction: "tel-aviv",
    entryUrls: [
      "https://www.tel-aviv.gov.il/Residents/Arnona/Pages/ArnonaDiscounts.aspx",
      "https://www.tel-aviv.gov.il/Residents/Arnona/Pages/PrivateDiscounts.aspx",
      "https://www.tel-aviv.gov.il/Residents/Arnona/Pages/PropertyDiscounts.aspx",
    ], allowPrefixes: ["https://www.tel-aviv.gov.il/Residents/Arnona/"], maxDepth: 1, maxPages: 40 },
  { slug: "muni-haifa", name: "Хайфа (арнона и льготы)", authority: "municipality", topic: "arnona", wave: 2, jurisdiction: "haifa",
    entryUrls: ["https://www.haifa.muni.il/"], allowPrefixes: ["https://www.haifa.muni.il/"], maxDepth: 2 },
  { slug: "muni-rishon", name: "Ришон-ле-Цион (арнона и льготы)", authority: "municipality", topic: "arnona", wave: 2, jurisdiction: "rishon-lezion",
    entryUrls: ["https://www.rishonlezion.muni.il/"], allowPrefixes: ["https://www.rishonlezion.muni.il/"], maxDepth: 2 },
  { slug: "muni-petahtikva", name: "Петах-Тиква (арнона и льготы)", authority: "municipality", topic: "arnona", wave: 2, jurisdiction: "petah-tikva",
    entryUrls: ["https://www.ptikva.org.il/"], allowPrefixes: ["https://www.ptikva.org.il/"], maxDepth: 2 },
  { slug: "muni-ashdod", name: "Ашдод (арнона и льготы)", authority: "municipality", topic: "arnona", wave: 2, jurisdiction: "ashdod",
    entryUrls: ["https://www.ashdod.muni.il/"], allowPrefixes: ["https://www.ashdod.muni.il/"], maxDepth: 2 },
  { slug: "muni-netanya", name: "Нетания (арнона и льготы)", authority: "municipality", topic: "arnona", wave: 2, jurisdiction: "netanya",
    entryUrls: ["https://www.netanya.muni.il/"], allowPrefixes: ["https://www.netanya.muni.il/"], maxDepth: 2 },
  { slug: "muni-beersheva", name: "Беэр-Шева (арнона и льготы)", authority: "municipality", topic: "arnona", wave: 2, jurisdiction: "beer-sheva",
    entryUrls: ["https://www.beer-sheva.muni.il/"], allowPrefixes: ["https://www.beer-sheva.muni.il/"], maxDepth: 2 },
  { slug: "muni-bneibrak", name: "Бней-Брак (арнона и льготы)", authority: "municipality", topic: "arnona", wave: 2, jurisdiction: "bnei-brak",
    entryUrls: ["https://www.bnei-brak.muni.il/"], allowPrefixes: ["https://www.bnei-brak.muni.il/"], maxDepth: 2 },
  { slug: "muni-holon", name: "Холон (арнона и льготы)", authority: "municipality", topic: "arnona", wave: 2, jurisdiction: "holon",
    entryUrls: ["https://www.holon.muni.il/"], allowPrefixes: ["https://www.holon.muni.il/"], maxDepth: 2 },
  // Карней-Шомрон: Иудея и Самария, региональные правила арноны могут отличаться от внутри-израильских.
  { slug: "muni-karneishomron", name: "Карней-Шомрон (арнона и льготы)", authority: "municipality", topic: "arnona", wave: 2, jurisdiction: "karnei-shomron",
    entryUrls: ["https://www.karneishomron.co.il/"], allowPrefixes: ["https://www.karneishomron.co.il/"], maxDepth: 2 },

  // ───── Волна 3: коммунальные ─────
  { slug: "iec", name: "Электрокомпания", authority: "iec", topic: "electricity", wave: 3,
    entryUrls: ["https://www.iec.co.il/"], allowPrefixes: ["https://www.iec.co.il/"] },
  { slug: "electricity-authority", name: "Управление электроэнергии", authority: "electricity-authority", topic: "electricity", wave: 3, renderJs: true,
    entryUrls: ["https://www.gov.il/he/departments/electricity_authority"], allowPrefixes: ["https://www.gov.il/he/departments/electricity_authority"] },
  { slug: "water-authority", name: "Управление водой", authority: "water-authority", topic: "water", wave: 3, renderJs: true,
    entryUrls: ["https://www.gov.il/he/departments/water_authority"], allowPrefixes: ["https://www.gov.il/he/departments/water_authority"] },
  { slug: "gas-energy", name: "Минэнерго (газ)", authority: "gas", topic: "gas", wave: 3, renderJs: true,
    entryUrls: ["https://www.gov.il/he/departments/ministry_of_energy"], allowPrefixes: ["https://www.gov.il/he/departments/ministry_of_energy"] },
];

/** Записать реестр в БД. Уже существующие источники не трогаем, чтобы не потерять отметки проверки. */
export async function seedSources(db: Db, defs: SourceDef[] = SOURCES) {
  let created = 0;
  for (const d of defs) {
    const exists = await db.source.findUnique({ where: { slug: d.slug } });
    if (exists) continue;
    await db.source.create({
      data: {
        slug: d.slug,
        name: d.name,
        authority: d.authority,
        topic: d.topic,
        wave: d.wave,
        jurisdiction: d.jurisdiction ?? "national",
        trustLevel: d.trustLevel ?? "OFFICIAL",
        entryUrls: d.entryUrls,
        allowPrefixes: d.allowPrefixes,
        maxDepth: d.maxDepth ?? 2,
        maxPages: d.maxPages ?? 200,
        renderJs: d.renderJs ?? false,
        needsCuration: true,
      },
    });
    created++;
  }
  return { created, total: defs.length };
}
