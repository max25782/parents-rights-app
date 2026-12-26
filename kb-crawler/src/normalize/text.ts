import { createHash } from "node:crypto";

export interface Section {
  /** стабильный идентификатор секции: от пути заголовков, а не от порядка */
  anchor: string;
  heading: string;
  level: number;
  text: string;
}

export interface NormalizedDoc {
  title: string | null;
  sections: Section[];
  /** весь текст документа: по нему считается хэш изменений */
  text: string;
  links: string[];
  needsOcr: boolean;
}

const BIDI_MARKS = /[‎‏‪-‮⁦-⁩﻿]/g;

/** Приводим текст к единому виду: NFKC, без невидимых bidi-меток, без лишних пробелов. */
export function cleanText(input: string): string {
  return input
    .normalize("NFKC")
    .replace(BIDI_MARKS, "")
    .replace(/ /g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Сборка секций с уникальными устойчивыми якорями. */
export class SectionBuilder {
  private sections: Section[] = [];
  private stack: { level: number; heading: string }[] = [];
  private used = new Map<string, number>();
  private current: { heading: string; level: number; lines: string[]; path: string } | null = null;

  constructor(private rootHeading: string) {
    this.current = { heading: rootHeading, level: 0, lines: [], path: "" };
  }

  heading(level: number, text: string) {
    this.flush();
    while (this.stack.length && this.stack[this.stack.length - 1].level >= level) this.stack.pop();
    this.stack.push({ level, heading: text });
    this.current = { heading: text, level, lines: [], path: this.stack.map((s) => s.heading).join(" > ") };
  }

  line(text: string) {
    const t = cleanText(text);
    if (t) this.current!.lines.push(t);
  }

  private flush() {
    const c = this.current;
    if (!c || c.lines.length === 0) return;
    const base = `s-${sha256(c.path || c.heading).slice(0, 8)}`;
    const n = (this.used.get(base) ?? 0) + 1;
    this.used.set(base, n);
    this.sections.push({
      anchor: n === 1 ? base : `${base}-${n}`,
      heading: c.heading,
      level: c.level,
      text: c.lines.join("\n"),
    });
    this.current = null;
  }

  build(): Section[] {
    this.flush();
    return this.sections;
  }
}

export function joinSections(sections: Section[]): string {
  return sections.map((s) => `${s.heading}\n${s.text}`).join("\n\n");
}
