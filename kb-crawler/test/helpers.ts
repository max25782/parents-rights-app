import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

export const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? "postgresql://pgtest@localhost:54329/postgres";

/** Интеграционные тесты идут только если доступен тестовый Postgres. */
export async function dbAvailable(): Promise<boolean> {
  const c = new pg.Client({ connectionString: TEST_DB_URL, connectionTimeoutMillis: 1500 });
  try {
    await c.connect();
    await c.end();
    return true;
  } catch {
    return false;
  }
}

/** Пересоздаёт схему тестовой базы. Через pg, чтобы не требовать psql на машине. */
export async function resetSchema() {
  const client = new pg.Client({ connectionString: TEST_DB_URL });
  await client.connect();
  try {
    await client.query(readFileSync(path.join(__dirname, "schema.sql"), "utf8"));
  } finally {
    await client.end();
  }
}

export const fixture = (name: string) => readFileSync(path.join(__dirname, "fixtures", name));

/** Минимальный PDF с одной строкой латинского текста. */
export function tinyPdf(text: string): Buffer {
  const stream = `BT /F1 18 Tf 72 700 Td (${text}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  offsets.forEach((o) => (out += `${String(o).padStart(10, "0")} 00000 n \n`));
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

export interface TestSite {
  server: Server;
  base: string;
  hits: Map<string, number>;
  setHtml(pathname: string, html: string): void;
  close(): Promise<void>;
}

/** Локальный «сайт» с robots.txt, ETag и PDF. */
export async function startSite(): Promise<TestSite> {
  const pages = new Map<string, string>();
  const hits = new Map<string, number>();
  const html = fixture("benefit.html").toString("utf8");
  pages.set("/benefits/", html);
  pages.set("/benefits/appeal", "<html><head><title>ערעור</title></head><body><main><h1>ערעור</h1><p>ניתן להגיש ערעור תוך 12 חודשים מיום קבלת ההחלטה.</p></main></body></html>");
  pages.set("/private/secret", "<html><body><main><h1>סודי</h1><p>לא להיכנס</p></main></body></html>");
  const pdf = tinyPdf("Claim form for child allowance, section one and two");

  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    hits.set(url.pathname, (hits.get(url.pathname) ?? 0) + 1);
    if (url.pathname === "/robots.txt") {
      res.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nDisallow: /private/\n");
      return;
    }
    if (url.pathname === "/files/form.pdf") {
      res.writeHead(200, { "content-type": "application/pdf" }).end(pdf);
      return;
    }
    const body = pages.get(url.pathname);
    if (!body) {
      res.writeHead(404).end("nope");
      return;
    }
    const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304).end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", etag }).end(body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    server,
    base: `http://127.0.0.1:${port}`,
    hits,
    setHtml: (p, h) => void pages.set(p, h),
    close: () => new Promise((r) => server.close(() => r())),
  };
}
