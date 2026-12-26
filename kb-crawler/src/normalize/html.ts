import * as cheerio from "cheerio";
import type { AnyNode, Element } from "domhandler";
import { cleanText, joinSections, SectionBuilder, type NormalizedDoc } from "./text";

const SKIP = new Set(["script", "style", "noscript", "svg", "iframe", "nav", "footer", "aside", "form", "button", "select"]);
const HEADINGS: Record<string, number> = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };
const LEAF_BLOCKS = new Set(["p", "dt", "dd", "blockquote", "pre", "figcaption", "caption"]);
const CONTAINERS = new Set([
  "div", "section", "article", "main", "ul", "ol", "dl", "table", "thead", "tbody", "tfoot", "details", "summary", "body", "figure",
]);

const SKIP_EXT = /\.(jpe?g|png|gif|svg|webp|ico|css|js|zip|rar|mp3|mp4|avi|mov|xlsx?|pptx?)(\?|$)/i;

/** Абсолютные ссылки без якорей. Только http(s). */
export function extractLinks(html: string, baseUrl: string): string[] {
  const $ = cheerio.load(html);
  const out = new Set<string>();
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (!href || href.startsWith("mailto:") || href.startsWith("tel:") || href.startsWith("javascript:")) return;
    try {
      const u = new URL(href, baseUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") return;
      u.hash = "";
      const s = u.toString();
      if (!SKIP_EXT.test(s)) out.add(s);
    } catch {
      /* битая ссылка */
    }
  });
  return [...out];
}

export function htmlToDoc(html: string, baseUrl: string): NormalizedDoc {
  const links = extractLinks(html, baseUrl);
  const $ = cheerio.load(html);
  const title = cleanText($("title").first().text() || $("h1").first().text()) || null;

  const root = $("main").first().length ? $("main").first() : $("[role=main]").first().length ? $("[role=main]").first() : $("body");
  const sb = new SectionBuilder(title ?? "Введение");
  let buffer = "";
  const flushBuffer = () => {
    if (buffer.trim()) sb.line(buffer);
    buffer = "";
  };

  const walk = (nodes: AnyNode[]) => {
    for (const node of nodes) {
      if (node.type === "text") {
        buffer += (node as unknown as { data: string }).data;
        continue;
      }
      if (node.type !== "tag") continue;
      const el = node as Element;
      const tag = el.tagName.toLowerCase();
      if (SKIP.has(tag) || $(el).attr("aria-hidden") === "true" || $(el).attr("hidden") !== undefined) continue;

      if (tag in HEADINGS) {
        flushBuffer();
        const text = cleanText($(el).text());
        if (text) sb.heading(HEADINGS[tag], text);
      } else if (tag === "br") {
        flushBuffer();
      } else if (tag === "tr") {
        flushBuffer();
        const cells = $(el)
          .children("th,td")
          .map((_, c) => cleanText($(c).text()))
          .get()
          .filter(Boolean);
        if (cells.length) sb.line(cells.join(" | "));
      } else if (tag === "li") {
        flushBuffer();
        const own = $(el)
          .contents()
          .filter((_, c) => !(c.type === "tag" && ["ul", "ol"].includes((c as Element).tagName.toLowerCase())))
          .text();
        if (cleanText(own)) sb.line(`• ${cleanText(own)}`);
        walk($(el).children("ul,ol").toArray());
      } else if (LEAF_BLOCKS.has(tag)) {
        flushBuffer();
        sb.line($(el).text());
      } else if (CONTAINERS.has(tag)) {
        flushBuffer();
        walk(el.children);
        flushBuffer();
      } else {
        walk(el.children); // inline: a, span, b, strong ...
      }
    }
  };

  walk(root.toArray());
  flushBuffer();

  const sections = sb.build();
  return { title, sections, text: joinSections(sections), links, needsOcr: false };
}
