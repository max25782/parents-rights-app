/**
 * Справочник населённых пунктов. Город принимается только по этому списку, а не по догадке «короткая строка без цифр».
 * slug совпадает с юрисдикцией в базе знаний, если такая есть; иначе это код города для профиля.
 */
export interface Settlement {
  slug: string;
  he: string;
  names: string[];
}

export const SETTLEMENTS: Settlement[] = [
  { slug: "jerusalem", he: "ירושלים", names: ["jerusalem", "иерусалим"] },
  { slug: "tel-aviv", he: "תל אביב", names: ["tel aviv", "tel-aviv", "тель авив", "тель-авив", "תל אביב יפו", "תל אביב-יפו"] },
  { slug: "haifa", he: "חיפה", names: ["haifa", "хайфа"] },
  { slug: "beer-sheva", he: "באר שבע", names: ["beer sheva", "beer-sheva", "беэр шева", "беэр-шева", "беер шева"] },
  { slug: "karnei-shomron", he: "קרני שומרון", names: ["karnei shomron", "karnei-shomron", "карней шомрон", "карней-шомрон", "карне шомрон"] },
  { slug: "netanya", he: "נתניה", names: ["netanya", "нетания"] },
  { slug: "rishon-lezion", he: "ראשון לציון", names: ["rishon lezion", "ришон лецион", "ришон-лецион"] },
  { slug: "petah-tikva", he: "פתח תקווה", names: ["petah tikva", "петах тиква"] },
  { slug: "ashdod", he: "אשדוד", names: ["ashdod", "ашдод"] },
  { slug: "ashkelon", he: "אשקלון", names: ["ashkelon", "ашкелон"] },
  { slug: "bnei-brak", he: "בני ברק", names: ["bnei brak", "бней брак"] },
  { slug: "holon", he: "חולון", names: ["holon", "холон"] },
  { slug: "ramat-gan", he: "רמת גן", names: ["ramat gan", "рамат ган"] },
  { slug: "bat-yam", he: "בת ים", names: ["bat yam", "бат ям"] },
  { slug: "herzliya", he: "הרצליה", names: ["herzliya", "герцлия"] },
  { slug: "kfar-saba", he: "כפר סבא", names: ["kfar saba", "кфар саба"] },
  { slug: "raanana", he: "רעננה", names: ["raanana", "раанана"] },
  { slug: "hod-hasharon", he: "הוד השרון", names: ["hod hasharon", "ход хашарон"] },
  { slug: "rehovot", he: "רחובות", names: ["rehovot", "реховот"] },
  { slug: "ness-ziona", he: "נס ציונה", names: ["ness ziona", "нес циiona", "нес-циона"] },
  { slug: "lod", he: "לוד", names: ["lod", "лод"] },
  { slug: "ramla", he: "רמלה", names: ["ramla", "рамла"] },
  { slug: "modiin", he: "מודיעין", names: ["modiin", "модиин", "מודיעין מכבים רעות"] },
  { slug: "beit-shemesh", he: "בית שמש", names: ["beit shemesh", "бейт шемеш"] },
  { slug: "nazareth", he: "נצרת", names: ["nazareth", "назарет"] },
  { slug: "nof-hagalil", he: "נוף הגליל", names: ["nof hagalil", "ноф хагалиль", "נצרת עילית"] },
  { slug: "acre", he: "עכו", names: ["acre", "akko", "акко"] },
  { slug: "nahariya", he: "נהריה", names: ["nahariya", "нагария"] },
  { slug: "karmiel", he: "כרמיאל", names: ["karmiel", "кармиэль"] },
  { slug: "tiberias", he: "טבריה", names: ["tiberias", "тверия"] },
  { slug: "safed", he: "צפת", names: ["safed", "цфат"] },
  { slug: "afula", he: "עפולה", names: ["afula", "афула"] },
  { slug: "eilat", he: "אילת", names: ["eilat", "эйлат"] },
  { slug: "dimona", he: "דימונה", names: ["dimona", "димона"] },
  { slug: "arad", he: "ערד", names: ["arad", "арад"] },
  { slug: "kiryat-gat", he: "קריית גת", names: ["kiryat gat", "кирьят гат"] },
  { slug: "kiryat-ata", he: "קריית אתא", names: ["kiryat ata", "кирьят ата"] },
  { slug: "kiryat-bialik", he: "קריית ביאליק", names: ["kiryat bialik", "кирьят бялик"] },
  { slug: "kiryat-motzkin", he: "קריית מוצקין", names: ["kiryat motzkin", "кирьят моцкин"] },
  { slug: "kiryat-yam", he: "קריית ים", names: ["kiryat yam", "кирьят ям"] },
  { slug: "kiryat-shmona", he: "קריית שמונה", names: ["kiryat shmona", "кирьят шмона"] },
  { slug: "hadera", he: "חדרה", names: ["hadera", "хадера"] },
  { slug: "pardes-hanna", he: "פרדס חנה כרכור", names: ["pardes hanna", "пардес хана"] },
  { slug: "zichron-yaakov", he: "זכרון יעקב", names: ["zichron yaakov", "зихрон яаков"] },
  { slug: "caesarea", he: "קיסריה", names: ["caesarea", "кейсария", "קיסריה"] },
  { slug: "or-yehuda", he: "אור יהודה", names: ["or yehuda", "ор йехуда"] },
  { slug: "yehud", he: "יהוד", names: ["yehud", "йехуд"] },
  { slug: "givatayim", he: "גבעתיים", names: ["givatayim", "гиватаим"] },
  { slug: "ramat-hasharon", he: "רמת השרון", names: ["ramat hasharon", "рамат хашарон"] },
  { slug: "givat-shmuel", he: "גבעת שמואל", names: ["givat shmuel", "гиват шмуэль"] },
  { slug: "rosh-haayin", he: "ראש העין", names: ["rosh haayin", "рош хааин"] },
  { slug: "elad", he: "אלעד", names: ["elad", "элад"] },
  { slug: "ariel", he: "אריאל", names: ["ariel", "ариэль"] },
  { slug: "maale-adumim", he: "מעלה אדומים", names: ["maale adumim", "маале адумим"] },
  { slug: "givat-zeev", he: "גבעת זאב", names: ["givat zeev", "гиват зеэв"] },
  { slug: "beit-ar-ye", he: "בית אריה", names: ["beit arye", "бейт арье"] },
  { slug: "or-akiva", he: "אור עקיבא", names: ["or akiva", "ор акива"] },
  { slug: "yokneam", he: "יקנעם", names: ["yokneam", "йокнеам"] },
  { slug: "migdal-haemek", he: "מגדל העמק", names: ["migdal haemek", "мигдаль хаэмек"] },
  { slug: "beit-shean", he: "בית שאן", names: ["beit shean", "бейт шеан"] },
  { slug: "sderot", he: "שדרות", names: ["sderot", "сдерот"] },
  { slug: "netivot", he: "נתיבות", names: ["netivot", "нетивот"] },
  { slug: "ofakim", he: "אופקים", names: ["ofakim", "офаким"] },
  { slug: "kiryat-malachi", he: "קריית מלאכי", names: ["kiryat malachi", "кирьят малахи"] },
  { slug: "yavne", he: "יבנה", names: ["yavne", "явне"] },
  { slug: "gedera", he: "גדרה", names: ["gedera", "гедера"] },
  { slug: "mazkeret-batya", he: "מזכרת בתיה", names: ["mazkeret batya", "мазкерет батья"] },
  { slug: "even-yehuda", he: "אבן יהודה", names: ["even yehuda", "эвен йехуда"] },
  { slug: "kadima", he: "קדימה צורן", names: ["kadima", "кадима"] },
  { slug: "tel-mond", he: "תל מונד", names: ["tel mond", "тель монд"] },
  { slug: "kochav-yair", he: "כוכב יאיר", names: ["kochav yair", "кохав яир"] },
  { slug: "shoham", he: "שוהם", names: ["shoham", "шохам"] },
  { slug: "tira", he: "טירה", names: ["tira", "тира"] },
  { slug: "tayibe", he: "טייבה", names: ["tayibe", "тайбе"] },
  { slug: "umm-al-fahm", he: "אום אל פחם", names: ["umm al fahm", "ум эль фахм"] },
  { slug: "sakhnin", he: "סחנין", names: ["sakhnin", "сахнин"] },
  { slug: "tamra", he: "טמרה", names: ["tamra", "тамра"] },
  { slug: "shefa-amr", he: "שפרעם", names: ["shefa amr", "шфарам"] },
  { slug: "rahat", he: "רהט", names: ["rahat", "рахат"] },
  { slug: "katzrin", he: "קצרין", names: ["katzrin", "кацрин"] },
  { slug: "metula", he: "מטולה", names: ["metula", "метула"] },
  { slug: "rosh-pina", he: "ראש פינה", names: ["rosh pina", "рош пина"] },
  { slug: "mitzpe-ramon", he: "מצפה רמון", names: ["mitzpe ramon", "мицпе рамон"] },
  { slug: "yeruham", he: "ירוחם", names: ["yeruham", "йерухам"] },
  { slug: "arara", he: "ערערה", names: ["arara", "арара"] },
  { slug: "baqa-al-gharbiyye", he: "באקה אל גרביה", names: ["baqa", "бака"] },
  { slug: "jaljulia", he: "ג'לג'וליה", names: ["jaljulia", "джальджулия"] },
  { slug: "kafr-qasim", he: "כפר קאסם", names: ["kafr qasim", "кфар касем"] },
  { slug: "kafr-kanna", he: "כפר כנא", names: ["kafr kanna", "кфар кана"] },
  { slug: "reineh", he: "ריינה", names: ["reineh", "рейне"] },
  { slug: "iksal", he: "אכסאל", names: ["iksal", "иксаль"] },
  { slug: "daburiyya", he: "דבוריה", names: ["daburiyya", "дабурия"] },
  { slug: "yafia", he: "יפיע", names: ["yafia", "яфия"] },
  { slug: "maghar", he: "מגאר", names: ["maghar", "магар"] },
  { slug: "kisra", he: "כסרא סמיע", names: ["kisra", "кисра"] },
  { slug: "daliyat-al-karmel", he: "דאלית אל כרמל", names: ["daliyat al karmel", "далийат аль кармель"] },
  { slug: "isifya", he: "עוספיה", names: ["isifya", "усфия"] },
  { slug: "fureidis", he: "פוריידיס", names: ["fureidis", "фурейдис"] },
  { slug: "jisr-az-zarqa", he: "ג'סר א זרקא", names: ["jisr az zarqa", "джиср аз зарка"] },
];

const INDEX = new Map<string, Settlement>();
for (const place of SETTLEMENTS) {
  if (!place.names && !place.he) continue;
  for (const name of [place.he, place.slug, ...place.names]) {
    const key = normalizePlace(name);
    if (key) INDEX.set(key, place);
  }
}

export function normalizePlace(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/["״'`]/g, "")
    .replace(/[-–—]/g, " ")
    .replace(/\s+/g, " ");
}

/** Код города из справочника. null: такого названия в справочнике нет. */
export function lookupSettlement(text: string): Settlement | null {
  const key = normalizePlace(text);
  if (!key) return null;
  const exact = INDEX.get(key);
  if (exact) return exact;
  // «גרים בקרני שומרון», «we live in Haifa»: ищем самое длинное название внутри ответа
  let best: Settlement | null = null;
  let bestLen = 0;
  for (const [name, place] of INDEX) {
    if (name.length < 3 || name.length <= bestLen) continue;
    if (key === name || key.includes(name)) {
      best = place;
      bestLen = name.length;
    }
  }
  return best;
}

export function settlementBySlug(slug: string): Settlement | undefined {
  return SETTLEMENTS.find((place) => place.slug === slug);
}

/** Слова, которые нельзя принять за имя ребёнка: это город из справочника. */
export function isSettlementWord(text: string): boolean {
  return lookupSettlement(text) !== null;
}
