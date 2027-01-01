import { apiLang } from "@/i18n/lang";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001/api";
const DEV_TOKEN = process.env.NEXT_PUBLIC_DEV_TOKEN;

export interface ChatAction {
  type: "upload_document" | "open_appeals" | "open_rights" | "choose_child";
}

export interface ApiMessage {
  id: string;
  role: "USER" | "ASSISTANT" | "SYSTEM";
  content: string;
  createdAt: string;
  actions?: ChatAction[];
}

function headers(): HeadersInit {
  return {
    "Content-Type": "application/json",
    "Accept-Language": apiLang(),
    ...(DEV_TOKEN ? { Authorization: `Bearer ${DEV_TOKEN}` } : {}),
  };
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as { code?: unknown; message?: unknown };
  if (typeof record.code === "string") return record.code;
  if (record.message && typeof record.message === "object") {
    const nested = (record.message as { code?: unknown }).code;
    if (typeof nested === "string") return nested;
  }
  return undefined;
}

async function fail(res: Response): Promise<ApiError> {
  if (res.status === 401) return new ApiError(401, "", "INVALID_TOKEN");
  const text = await res.text();
  let code: string | undefined;
  let message = "";
  if (text) {
    try {
      const body = JSON.parse(text) as { message?: unknown };
      code = errorCode(body);
      if (typeof body.message === "string" && body.message.trim()) message = body.message;
    } catch {
      message = text;
    }
  }
  return new ApiError(res.status, message, code);
}

function apiUrl(path: string, query?: Record<string, string | undefined>): string {
  const url = new URL(`${API_URL}${path}`);
  url.searchParams.set("lang", apiLang());
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value) url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

export async function createConversation(childId: string): Promise<string> {
  const res = await fetch(`${API_URL}/conversations`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ childId, lang: apiLang() }),
  });
  if (!res.ok) throw await fail(res);
  const body = (await res.json()) as { id: string };
  return body.id;
}

export async function listMessages(id: string): Promise<ApiMessage[]> {
  const res = await fetch(`${API_URL}/conversations/${id}/messages`, { headers: headers() });
  if (!res.ok) throw await fail(res);
  return res.json() as Promise<ApiMessage[]>;
}

const FILE_MIME: Record<string, string> = {
  "application/pdf": "application/pdf",
  "image/jpeg": "image/jpeg",
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/png": "image/png",
  "image/webp": "image/webp",
  "image/heic": "image/heic",
  "image/heif": "image/heic",
};

function fileMime(file: File): string | undefined {
  const byType = FILE_MIME[file.type.toLowerCase()];
  if (byType) return byType;
  const name = file.name.toLowerCase();
  if (name.endsWith(".pdf")) return "application/pdf";
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".webp")) return "image/webp";
  if (name.endsWith(".heic") || name.endsWith(".heif")) return "image/heic";
  return undefined;
}

interface UploadTicket {
  documentId: string;
  direct?: boolean;
  upload: { url: string; fields: Record<string, string> };
}

/** Кладёт файл в хранилище и привязывает его к ребёнку. */
export async function uploadDocument(file: File, childId: string): Promise<void> {
  const mime = fileMime(file);
  if (!mime) throw new ApiError(400, "", "MIME_MISMATCH");
  if (file.size === 0) throw new ApiError(400, "", "EMPTY_FILE");
  if (file.size > 15 * 1024 * 1024) throw new ApiError(413, "", "FILE_TOO_LARGE");

  const ticketRes = await fetch(apiUrl("/documents/upload-url"), {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ mime, childId }),
  });
  if (!ticketRes.ok) throw await fail(ticketRes);
  const ticket = (await ticketRes.json()) as UploadTicket;

  if (ticket.direct) {
    const form = new FormData();
    form.append("file", file);
    const saved = await fetch(apiUrl(`/documents/${ticket.documentId}/content`), {
      method: "POST",
      headers: {
        "Accept-Language": apiLang(),
        ...(DEV_TOKEN ? { Authorization: `Bearer ${DEV_TOKEN}` } : {}),
      },
      body: form,
    });
    if (!saved.ok) throw await fail(saved);
  } else {
    const form = new FormData();
    for (const [key, value] of Object.entries(ticket.upload.fields)) form.append(key, value);
    form.append("file", file);
    const saved = await fetch(ticket.upload.url, { method: "POST", body: form });
    if (!saved.ok) throw new ApiError(saved.status, "", "STORAGE_REJECTED");
  }

  const confirmed = await fetch(apiUrl(`/documents/${ticket.documentId}/confirm`), {
    method: "POST",
    headers: headers(),
  });
  if (!confirmed.ok) throw await fail(confirmed);
}

export async function sendMessage(id: string, text: string): Promise<ApiMessage[]> {
  const res = await fetch(`${API_URL}/conversations/${id}/messages`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text, lang: apiLang() }),
  });
  if (!res.ok) throw await fail(res);
  return res.json() as Promise<ApiMessage[]>;
}

export type StreamEvent =
  | { event: "status"; text: string }
  | { event: "messages"; messages: ApiMessage[] }
  | { event: "done" }
  | { event: "error"; code?: string };

function parseBlock(raw: string): { event: string; data: string } | null {
  let event = "message";
  const data: string[] = [];
  for (const line of raw.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  }
  if (data.length === 0) return null;
  return { event, data: data.join("\n") };
}

async function readEventStream(body: ReadableStream<Uint8Array>, onEvent: (event: string, data: string) => void | Promise<void>): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const take = async (final: boolean) => {
    buffer = buffer.replace(/\r\n/g, "\n");
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const parsed = parseBlock(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + 2);
      if (parsed) await onEvent(parsed.event, parsed.data);
      boundary = buffer.indexOf("\n\n");
    }
    if (final && buffer.trim()) {
      const parsed = parseBlock(buffer);
      if (parsed) await onEvent(parsed.event, parsed.data);
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      await take(true);
      return;
    }
    buffer += decoder.decode(value, { stream: true });
    await take(false);
  }
}

function asStreamEvent(event: string, raw: string): StreamEvent | null {
  let data: unknown;
  try {
    data = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (event === "status" && data && typeof data === "object" && typeof (data as { text?: unknown }).text === "string") {
    return { event: "status", text: (data as { text: string }).text };
  }
  if (event === "messages" && Array.isArray(data)) return { event: "messages", messages: data as ApiMessage[] };
  if (event === "done") return { event: "done" };
  if (event === "error") {
    const code = data && typeof data === "object" && typeof (data as { code?: unknown }).code === "string" ? (data as { code: string }).code : undefined;
    return { event: "error", code };
  }
  return null;
}

/**
 * Отправка потоком SSE. Если поток недоступен (нет тела, сеть оборвалась до первого события),
 * уходит обычный POST /messages.
 */
export async function sendMessageStream(id: string, text: string, onEvent: (event: StreamEvent) => void): Promise<void> {
  const deliver = (messages: ApiMessage[]) => {
    onEvent({ event: "messages", messages });
    onEvent({ event: "done" });
  };
  const fallback = async () => {
    deliver(await sendMessage(id, text));
  };
  if (typeof ReadableStream === "undefined") {
    await fallback();
    return;
  }

  let res: Response;
  try {
    res = await fetch(`${API_URL}/conversations/${id}/messages/stream`, {
      method: "POST",
      headers: { ...headers(), Accept: "text/event-stream" },
      body: JSON.stringify({ text, lang: apiLang() }),
    });
  } catch {
    await fallback();
    return;
  }
  if (!res.ok) throw await fail(res);
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    deliver((await res.json()) as ApiMessage[]);
    return;
  }
  if (!res.body || !contentType.includes("text/event-stream")) {
    await fallback();
    return;
  }

  let sawEvent = false;
  try {
    await readEventStream(res.body, async (event, raw) => {
      const parsed = asStreamEvent(event, raw);
      if (!parsed) return;
      sawEvent = true;
      onEvent(parsed);
      if (parsed.event === "status") await new Promise((resolve) => setTimeout(resolve, 0));
    });
  } catch (error) {
    if (sawEvent) throw error;
    await fallback();
    return;
  }
  if (!sawEvent) await fallback();
}

export interface RightsAmount {
  label?: unknown;
  value?: unknown;
  asOf?: unknown;
}

export interface RightsHowTo {
  text?: unknown;
  kind?: unknown;
  url?: unknown;
}

export interface RightsText {
  text?: unknown;
}

export interface RightsSource {
  url?: unknown;
  quote?: unknown;
}

export interface RightsBenefit {
  slug: string;
  nameRu: string | null;
  nameHe: string | null;
  provider: string | null;
  jurisdiction: string;
  verdict: "likely" | "unknown" | "unlikely";
  missingFacts: string[];
  amounts: RightsAmount[];
  howToApply: RightsHowTo[];
  requiredDocuments: RightsText[];
  deadlines: RightsText[];
  sources: RightsSource[];
}

export interface RightsQuestion {
  fact: string;
  questionHe: string | null;
  questionRu: string | null;
}

export interface RightsResponse {
  childId: string;
  residence: string | null;
  benefits: RightsBenefit[];
  questions: RightsQuestion[];
  noteHe?: string | null;
  noteRu?: string | null;
  disclaimerHe?: string | null;
  disclaimerRu?: string | null;
}

export interface ChildDiagnosis {
  id: string;
  code: string;
  name: string | null;
  confirmedByParent: boolean;
}

export interface ChildSummary {
  id: string;
  nickname: string;
  birthDate?: string;
  facts?: Record<string, unknown>;
  diagnoses?: ChildDiagnosis[];
}

export async function getRights(childId?: string): Promise<RightsResponse> {
  const res = await fetch(apiUrl("/rights", { childId }), { headers: headers() });
  if (!res.ok) throw await fail(res);
  return res.json() as Promise<RightsResponse>;
}

export async function listChildren(): Promise<ChildSummary[]> {
  const res = await fetch(apiUrl("/children"), { headers: headers() });
  if (!res.ok) throw await fail(res);
  return res.json() as Promise<ChildSummary[]>;
}

export async function createChild(input: { nickname: string; birthDate: string }): Promise<ChildSummary> {
  const res = await fetch(apiUrl("/children"), {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ nickname: input.nickname, birthDate: input.birthDate }),
  });
  if (!res.ok) throw await fail(res);
  return res.json() as Promise<ChildSummary>;
}

/** Стирает данные ребёнка, кроме имени и даты рождения. */
export async function forgetChild(id: string): Promise<ChildSummary> {
  const res = await fetch(apiUrl(`/children/${id}/memory`), {
    method: "DELETE",
    headers: headers(),
  });
  if (!res.ok) throw await fail(res);
  return res.json() as Promise<ChildSummary>;
}

export async function updateChild(
  id: string,
  input: { nickname?: string; birthDate?: string; facts?: Record<string, unknown>; replaceFacts?: boolean },
): Promise<ChildSummary> {
  const res = await fetch(apiUrl(`/children/${id}`), {
    method: "PATCH",
    headers: headers(),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await fail(res);
  return res.json() as Promise<ChildSummary>;
}

export async function addDiagnosis(id: string, code: string): Promise<ChildDiagnosis> {
  const res = await fetch(apiUrl(`/children/${id}/diagnoses`), {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ code }),
  });
  if (!res.ok) throw await fail(res);
  return res.json() as Promise<ChildDiagnosis>;
}

export async function removeDiagnosis(id: string, diagnosisId: string): Promise<void> {
  const res = await fetch(apiUrl(`/children/${id}/diagnoses/${diagnosisId}`), {
    method: "DELETE",
    headers: headers(),
  });
  if (!res.ok) throw await fail(res);
}

export interface Overview {
  children: number;
  conversation: { started: boolean };
  documents: { count: number; needsReview: number };
  rights: { likely: number; calculated: boolean };
}

export async function getOverview(): Promise<Overview> {
  const res = await fetch(apiUrl("/overview"), { headers: headers() });
  if (!res.ok) throw await fail(res);
  return res.json() as Promise<Overview>;
}

export interface ApiDocument {
  id: string;
  mime: string;
  status: string;
  failureCode: string | null;
  childId: string | null;
  uploadedAt: string;
}

export interface DocumentField {
  id: string;
  fieldKey: string;
  value: string;
  quote?: string | null;
  parentConfirmed: boolean;
}

export async function getDocumentFields(id: string): Promise<DocumentField[]> {
  const res = await fetch(apiUrl(`/documents/${id}/fields`), { headers: headers() });
  if (!res.ok) throw await fail(res);
  const body = (await res.json()) as { fields: DocumentField[] };
  return body.fields;
}

export async function confirmDocumentFields(id: string): Promise<void> {
  const res = await fetch(apiUrl(`/documents/${id}/fields/confirm`), {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ confirmAll: true }),
  });
  if (!res.ok) throw await fail(res);
}

export async function listDocuments(): Promise<ApiDocument[]> {
  const res = await fetch(apiUrl("/documents"), { headers: headers() });
  if (!res.ok) throw await fail(res);
  return res.json() as Promise<ApiDocument[]>;
}
