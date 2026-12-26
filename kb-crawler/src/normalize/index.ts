import { htmlToDoc } from "./html";
import { pdfToDoc } from "./pdf";
import type { NormalizedDoc } from "./text";

export * from "./text";

export type DocKind = "html" | "pdf" | "unsupported";

export function detectKind(contentType: string, url: string): DocKind {
  const ct = contentType.toLowerCase();
  if (ct.includes("pdf") || /\.pdf(\?|$)/i.test(url)) return "pdf";
  if (ct.includes("html") || ct.includes("xml")) return "html";
  return "unsupported";
}

export async function normalize(kind: DocKind, body: Buffer, url: string): Promise<NormalizedDoc | null> {
  if (kind === "html") return htmlToDoc(body.toString("utf8"), url);
  if (kind === "pdf") return pdfToDoc(body, decodeURIComponent(url.split("/").pop() ?? "PDF"));
  return null;
}
