import { cleanText, joinSections, SectionBuilder, type NormalizedDoc } from "./text";

/** Если на странице меньше столько символов, считаем PDF сканом и отправляем на OCR. */
const MIN_CHARS_PER_PAGE = 40;

interface TextItem {
  str: string;
  transform: number[];
}

/**
 * Текст из PDF построчно (по координате Y), секция = страница.
 * Внимание: порядок букв в ивритских PDF зависит от того, как документ собран.
 * Результат на реальных PDF надо проверить глазами, а при плохом порядке отправлять на OCR.
 */
export async function pdfToDoc(data: Buffer, fallbackTitle: string): Promise<NormalizedDoc> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(data),
    useSystemFonts: true,
    disableFontFace: true,
  }).promise;

  const sb = new SectionBuilder(fallbackTitle);
  let totalChars = 0;

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const lines = new Map<number, TextItem[]>();
    for (const item of content.items as TextItem[]) {
      if (!("str" in item) || !item.str.trim()) continue;
      const y = Math.round(item.transform[5] / 3) * 3; // допуск на небольшой разброс по высоте
      (lines.get(y) ?? lines.set(y, []).get(y)!).push(item);
    }
    sb.heading(1, `Страница ${p}`);
    for (const y of [...lines.keys()].sort((a, b) => b - a)) {
      const items = lines.get(y)!.sort((a, b) => a.transform[4] - b.transform[4]);
      const line = cleanText(items.map((i) => i.str).join(" "));
      if (line) {
        sb.line(line);
        totalChars += line.length;
      }
    }
  }

  const sections = sb.build();
  const needsOcr = doc.numPages === 0 || totalChars / doc.numPages < MIN_CHARS_PER_PAGE;
  await doc.loadingTask.destroy();
  return { title: fallbackTitle, sections, text: joinSections(sections), links: [], needsOcr };
}
