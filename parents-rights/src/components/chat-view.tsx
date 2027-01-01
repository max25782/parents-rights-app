"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type MouseEvent,
} from "react";
import {
  ChevronLeft,
  Lock,
  Paperclip,
  SendHorizontal,
  Upload,
} from "lucide-react";

import { ChildGate, useChildSelection } from "@/components/child-setup";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { messageFor } from "@/i18n/errors";
import type { Messages } from "@/i18n/messages";
import {
  ApiError,
  createConversation,
  confirmDocumentFields,
  getDocumentFields,
  listDocuments,
  listMessages,
  sendMessageStream,
  uploadDocument,
  type ApiDocument,
  type DocumentField,
  type ApiMessage,
  type ChatAction,
} from "@/lib/chat-api";
import { isId, openConversation, readChatReset, readConversationId, writeConversationId } from "@/lib/selected-child";
import { wordDelayMs, wordPrefixes } from "@/lib/type-reply";
import { cn } from "@/lib/utils";

type ChatMessage = {
  id: string;
  role: "assistant" | "user";
  text: string;
  actions?: ChatAction[];
};

const WELCOME_ID = "welcome";

function fieldLine(field: DocumentField, t: Messages): string {
  const label = t.field[field.fieldKey] ?? t.fieldGeneric;
  const raw = t.fieldValue[field.value] ?? field.value;
  const value = field.fieldKey === "disability_percent" ? `${raw}%` : raw;
  return `${label}: ${value}`;
}

function documentCaption(document: ApiDocument, readFields: DocumentField[], t: Messages): string {
  if (document.status === "UPLOADED" || document.status === "PROCESSING" || document.status === "UPLOADING") return t.docReading;
  if (document.failureCode === "READER_UNAVAILABLE") return t.docNotRead;
  if (document.status === "FAILED" || readFields.length === 0) return t.docTextMissing;
  return readFields.map((field) => (field.fieldKey === "benefit" && field.value !== "letter" ? field.value : field.fieldKey === "benefit" && field.quote ? field.quote : fieldLine(field, t))).join("\n");
}

function MessageBody({ text, typing }: { text: string; typing: boolean }) {
  const parts = text.split("\n");
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {parts.map((part, index) => (
        <p key={`${index}-${part.slice(0, 12)}`} dir="auto" className="break-words whitespace-pre-wrap">
          {part || "\u00a0"}
          {typing && index === parts.length - 1 && <span className="caret-blink" aria-hidden />}
        </p>
      ))}
    </div>
  );
}

async function showDocuments(
  childId: string,
  setDocuments: (rows: ApiDocument[]) => void,
  setFields: (rows: Record<string, DocumentField[]>) => void,
): Promise<void> {
  const rows = (await listDocuments()).filter((row) => row.childId === childId);
  setDocuments(rows);
  const detailed = await Promise.all(
    rows
      .filter((row) => row.status === "NEEDS_REVIEW" || row.status === "READY")
      .map(async (row) => [row.id, await getDocumentFields(row.id)] as const),
  );
  setFields(Object.fromEntries(detailed));
}

function statusLabel(text: string | null, fallback: string): string {
  const raw = (text ?? "").trim().replace(/[.\u2026]+$/u, "").trim();
  return raw || fallback;
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReduced(query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);
  return reduced;
}

function TypingDots() {
  return (
    <span className="ms-1 inline-flex gap-0.5" aria-hidden>
      <span className="typing-dot">.</span>
      <span className="typing-dot">.</span>
      <span className="typing-dot">.</span>
    </span>
  );
}

function toChat(message: ApiMessage): ChatMessage | null {
  if (message.role === "SYSTEM") return null;
  return {
    id: message.id,
    role: message.role === "USER" ? "user" : "assistant",
    text: message.content,
    actions: message.actions,
  };
}

/** Экран 3: разговор с ассистентом. Сообщения уходят в бэкенд. */
export function ChatView() {
  const t = useLanguage().t;
  const requestedParam = useSearchParams().get("conversation");
  const requestedId = isId(requestedParam) ? requestedParam : undefined;
  const child = useChildSelection();
  const [messages, setMessages] = useState<ChatMessage[]>([{ id: WELCOME_ID, role: "assistant", text: "" }]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [typingId, setTypingId] = useState<string | null>(null);
  const [shown, setShown] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [canRetry, setCanRetry] = useState(false);
  const [retryText, setRetryText] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [documents, setDocuments] = useState<ApiDocument[]>([]);
  const [fields, setFields] = useState<Record<string, DocumentField[]>>({});
  const [ready, setReady] = useState(false);
  const [chatEpoch, setChatEpoch] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [errorFallback, setErrorFallback] = useState<"errorOpenChat" | "errorShowDocuments" | "errorReply" | "errorUpload" | "errorSaveChildFirst">("errorOpenChat");
  const reducedMotion = useReducedMotion();
  const conversationId = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  const typingRef = useRef<string | null>(null);
  const typingText = useRef("");
  const stickRef = useRef(true);
  const ignoreScroll = useRef(false);

  const [trackedRequest, setTrackedRequest] = useState(requestedId);
  if (trackedRequest !== requestedId) {
    setTrackedRequest(requestedId);
    setTypingId(null);
    setShown("");
    setStatus(null);
    setPending(false);
  }

  useEffect(() => {
    typingRef.current = null;
  }, [requestedId]);

  const locked = pending || typingId !== null;

  function handleScroll() {
    const log = logRef.current;
    if (!log) return;
    if (ignoreScroll.current) {
      ignoreScroll.current = false;
      return;
    }
    stickRef.current = log.scrollHeight - log.scrollTop - log.clientHeight < 64;
  }

  useEffect(() => {
    const log = logRef.current;
    if (!log || !stickRef.current) return;
    ignoreScroll.current = true;
    log.scrollTop = log.scrollHeight;
    const frame = requestAnimationFrame(() => {
      ignoreScroll.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [messages, shown, pending, status, error, documents]);

  function finishTyping() {
    if (!typingRef.current) return;
    const full = typingText.current;
    typingRef.current = null;
    setShown(full);
    setTypingId(null);
    setAnnouncement(full);
  }

  function startTyping(id: string, text: string) {
    typingText.current = text;
    const steps = wordPrefixes(text);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || steps.length <= 1) {
      typingRef.current = null;
      setShown(text);
      setTypingId(null);
      setAnnouncement(text);
      return;
    }
    typingRef.current = id;
    setShown(steps[0] ?? "");
    setTypingId(id);
  }

  useEffect(() => {
    if (!typingId) return;
    const full = typingText.current;
    const steps = wordPrefixes(full);
    if (steps.length <= 1) return;
    let index = 0;
    const delay = wordDelayMs(steps.length);
    const timer = window.setInterval(() => {
      const reducedNow = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (typingRef.current !== typingId) {
        window.clearInterval(timer);
        return;
      }
      index += 1;
      if (reducedNow || index >= steps.length - 1) {
        window.clearInterval(timer);
        typingRef.current = null;
        setShown(full);
        setTypingId(null);
        setAnnouncement(full);
        return;
      }
      setShown(steps[index] ?? full);
    }, delay);
    return () => window.clearInterval(timer);
  }, [typingId]);

  useEffect(() => {
    const sync = () => setChatEpoch(readChatReset());
    sync();
    window.addEventListener("parents-rights-chat-reset", sync);
    return () => window.removeEventListener("parents-rights-chat-reset", sync);
  }, []);

  useEffect(() => {
    const childId = child.childId;
    if (child.phase !== "ready" || !childId) return;
    let cancelled = false;
    async function open(idForChild: string) {
      setDocuments([]);
      try {
        const stored = readConversationId(idForChild);
        let id = requestedId ?? (await openConversation(idForChild, createConversation));
        if (requestedId) writeConversationId(idForChild, requestedId);
        if (cancelled) return;
        conversationId.current = id;
        let history: ChatMessage[] = [];
        try {
          history = (await listMessages(id)).flatMap((message) => {
            const chat = toChat(message);
            return chat ? [chat] : [];
          });
        } catch (historyError) {
          if (!(historyError instanceof ApiError) || historyError.status !== 404 || !stored) throw historyError;
          id = await createConversation(idForChild);
          writeConversationId(idForChild, id);
          conversationId.current = id;
          history = (await listMessages(id)).flatMap((message) => {
            const chat = toChat(message);
            return chat ? [chat] : [];
          });
        }
        if (cancelled) return;
        setReady(true);
        const hasUser = history.some((message) => message.role === "user");
        setMessages(hasUser ? [{ id: WELCOME_ID, role: "assistant", text: "" }, ...history] : history.length > 0 ? history : [{ id: WELCOME_ID, role: "assistant", text: "" }]);
        if (!hasUser) setDocuments([]);
        try {
          if (!cancelled && hasUser) await showDocuments(idForChild, setDocuments, setFields);
        } catch (docsError) {
          if (!cancelled) {
            setErrorFallback("errorShowDocuments");
            setError(docsError);
          }
        }
      } catch (openError) {
        if (!cancelled) {
          setErrorFallback("errorOpenChat");
          setError(openError);
        }
      }
    }
    void open(childId);
    return () => {
      cancelled = true;
    };
  }, [child.phase, child.childId, requestedId, chatEpoch]);

  const hasUserMessage = messages.some((message) => message.role === "user");
  useEffect(() => {
    const childId = child.childId;
    if (!hasUserMessage || child.phase !== "ready" || !childId) return;
    void showDocuments(childId, setDocuments, setFields).catch(() => undefined);
  }, [hasUserMessage, child.phase, child.childId]);

  const reading = documents.some((document) => document.status === "UPLOADED" || document.status === "PROCESSING");
  const waitingForFollowup = documents.length > 0 && !messages.some((message) => /יש עוד מסמכים|Есть ещё документы/.test(message.text));
  useEffect(() => {
    const childId = child.childId;
    if ((!reading && !waitingForFollowup) || child.phase !== "ready" || !childId) return;
    const timer = setInterval(() => {
      void showDocuments(childId, setDocuments, setFields).catch(() => undefined);
      const id = conversationId.current;
      if (!id) return;
      void listMessages(id)
        .then((rows) => {
          const history = rows.flatMap((message) => {
            const chat = toChat(message);
            return chat ? [chat] : [];
          });
          setMessages((current) => {
            const known = new Set(current.map((message) => message.id));
            const added = history.filter((message) => !known.has(message.id));
            return added.length ? [...current, ...added] : current;
          });
        })
        .catch(() => undefined);
    }, 3000);
    return () => clearInterval(timer);
  }, [reading, waitingForFollowup, child.phase, child.childId]);

  function applyIncoming(incoming: ChatMessage[]) {
    let reply: ChatMessage | null = null;
    for (const message of incoming) {
      if (message.role === "assistant") reply = message;
    }
    setMessages((prev) => {
      const withoutLocal = prev.filter((message) => !message.id.startsWith("local-"));
      const known = new Set(withoutLocal.map((message) => message.id));
      return [...withoutLocal, ...incoming.filter((message) => !known.has(message.id))];
    });
    setStatus(null);
    setPending(false);
    if (reply) startTyping(reply.id, reply.text);
  }

  async function submit(text: string, retry = false) {
    const id = conversationId.current;
    if (!id || busyRef.current || typingRef.current) return;
    busyRef.current = true;
    stickRef.current = true;
    setError(null);
    setCanRetry(false);
    setPending(true);
    setStatus(null);
    setRetryText(text);
    if (!retry) setMessages((prev) => [...prev, { id: `local-${Date.now()}`, role: "user", text }]);
    let gotMessages = false;
    try {
      await sendMessageStream(id, text, (event) => {
        if (event.event === "status") setStatus(event.text);
        if (event.event === "messages") {
          gotMessages = true;
          applyIncoming(event.messages.flatMap((message) => {
            const chat = toChat(message);
            return chat ? [chat] : [];
          }));
        }
        if (event.event === "error") {
          setStatus(null);
          setPending(false);
          setErrorFallback("errorReply");
          setError(new ApiError(500, "", "FAILED"));
          setCanRetry(true);
        }
        if (event.event === "done") {
          setPending(false);
          if (gotMessages) {
            setRetryText(null);
            setCanRetry(false);
          }
        }
      });
    } catch (sendError) {
      if (!gotMessages) {
        setStatus(null);
        setPending(false);
        setErrorFallback("errorReply");
        setError(sendError);
        setCanRetry(true);
      }
    } finally {
      busyRef.current = false;
      setPending(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || locked) return;
    setDraft("");
    void submit(text);
  }

  async function handleFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0) return;
    if (!child.childId) {
      setErrorFallback("errorSaveChildFirst");
      setError(new Error("child"));
      return;
    }
    setUploading(true);
    setError(null);
    try {
      for (const file of files) await uploadDocument(file, child.childId);
      await showDocuments(child.childId, setDocuments, setFields);
    } catch (uploadError) {
      setErrorFallback("errorUpload");
      setError(uploadError);
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-16 shrink-0 items-center gap-1 border-b bg-card ps-1 pe-4">
        <Button asChild variant="ghost" size="icon" aria-label={t.backHome}>
          <Link href="/home">
            <ChevronLeft className="mirror-inline size-6" aria-hidden />
          </Link>
        </Button>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[17px] leading-[22px] font-bold">{t.chatTitle}</span>
          <span className="text-[13px] leading-4 text-muted-foreground">{t.stepOf(1, 4)}</span>
        </div>
        <span className="flex shrink-0 items-center gap-1.5 text-[13px] text-muted-foreground">
          <Lock className="size-4" aria-hidden />
          {t.protectedLabel}
        </span>
      </header>

      <div
        ref={logRef}
        role="log"
        onScroll={handleScroll}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto px-4 pt-5 pb-3"
      >
        {child.phase !== "ready" && <ChildGate selection={child} />}
        {child.phase === "ready" && messages.map((message) => {
          const isTyping = message.id === typingId;
          const visible = message.id === WELCOME_ID ? t.welcome : isTyping ? shown : message.text;
          return (
            <div
              key={message.id}
              onClick={(event: MouseEvent<HTMLDivElement>) => {
                if (!isTyping) return;
                if ((event.target as HTMLElement).closest("button")) return;
                finishTyping();
              }}
              className={cn(
                "flex max-w-[85%] min-w-0 flex-col gap-3 rounded-2xl px-3.5 py-3 text-[15px] leading-[22px]",
                message.role === "assistant"
                  ? "self-start rounded-es-sm border bg-card"
                  : "self-end rounded-ee-sm bg-primary text-primary-foreground",
              )}
            >
              <div aria-busy={isTyping || undefined}>
                <MessageBody text={visible} typing={isTyping} />
              </div>
              {isTyping && (
                <button
                  type="button"
                  className="self-start text-[13px] leading-4 text-muted-foreground underline-offset-2 hover:underline"
                  onClick={finishTyping}
                >
                  {t.skip}
                </button>
              )}
              {!isTyping && (message.actions?.some((action) => action.type === "upload_document") || /יש עוד מסמכים|Есть ещё документы/.test(message.text)) && (
                <>
                  <Button type="button" onClick={() => fileInputRef.current?.click()}>
                    <Upload aria-hidden />
                    {t.uploadChip}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={locked}
                    onClick={() => void submit(/יש עוד מסמכים|Есть ещё документы/.test(message.text) ? t.noMoreDocs : t.noDocumentsChip)}
                  >
                    {/יש עוד מסמכים|Есть ещё документы/.test(message.text) ? t.noMoreDocs : t.noDocumentsChip}
                  </Button>
                </>
              )}
              {!isTyping && message.actions?.some((action) => action.type === "open_rights") && child.childId && (
                <Button asChild variant="secondary" size="sm">
                  <Link href={`/rights?childId=${child.childId}`}>{t.rightsChip}</Link>
                </Button>
              )}
            </div>
          );
        })}
        {documents.map((document) => {
          const readFields = fields[document.id] ?? [];
          const canConfirm = readFields.some((field) => !field.parentConfirmed && (field.fieldKey === "disability_percent" || field.fieldKey === "diagnosis"));
          return (
            <div
              key={document.id}
              className="self-end flex max-w-[85%] flex-col gap-2 rounded-2xl rounded-ee-sm bg-secondary px-3.5 py-2 text-[15px] leading-[22px]"
            >
              <span>{document.mime === "application/pdf" ? "PDF" : t.photo}</span>
              <span className="text-xs break-words whitespace-pre-wrap text-muted-foreground" dir="auto">{documentCaption(document, readFields, t)}</span>
              {canConfirm && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={pending}
                  onClick={() => {
                    const childId = child.childId;
                    if (!childId) return;
                    void confirmDocumentFields(document.id).then(() => showDocuments(childId, setDocuments, setFields));
                  }}
                >
                  {t.confirmField}
                </Button>
              )}
            </div>
          );
        })}
        {pending && !typingId && (
          <p className="self-start px-1 text-[13px] leading-5 text-muted-foreground">
            {statusLabel(status, t.typing)}
            {reducedMotion ? "…" : <TypingDots />}
          </p>
        )}
        {error !== null && (
          <div className="self-start flex max-w-full flex-col items-start gap-2 rounded-2xl border border-warning-border bg-warning px-3.5 py-3 text-[14px] leading-5">
            <p className="break-words">{messageFor(error, t, errorFallback)}</p>
            {canRetry && retryText && (
              <Button type="button" size="sm" variant="secondary" disabled={locked} onClick={() => void submit(retryText, true)}>
                {t.retry}
              </Button>
            )}
          </div>
        )}
        <div className="sr-only" aria-live="polite">{announcement}</div>
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={handleSubmit}
        className="flex shrink-0 items-center gap-2 border-t bg-card px-3 pt-2.5 pb-3.5"
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf,image/*"
          multiple
          className="hidden"
          tabIndex={-1}
          aria-hidden
          onChange={handleFiles}
        />
        <Button
          type="button"
          variant="secondary"
          size="icon"
          aria-label={t.attachFile}
          disabled={!ready || pending || uploading}
          onClick={() => fileInputRef.current?.click()}
        >
          <Paperclip className="size-[22px]" aria-hidden />
        </Button>
        <Label htmlFor="reply" className="sr-only">
          {t.replyLabel}
        </Label>
        <Input
          id="reply"
          name="reply"
          autoComplete="off"
          placeholder={t.replyPlaceholder}
          value={draft}
          disabled={locked || uploading || !ready}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button type="submit" size="icon" aria-label={t.send} disabled={locked || uploading || !ready}>
          <SendHorizontal className="mirror-inline size-[22px]" aria-hidden />
        </Button>
      </form>
    </div>
  );
}
