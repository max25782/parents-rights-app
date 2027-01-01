"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  useEffect,
  useEffectEvent,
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
import { DocumentReviewCard } from "@/components/document-review-card";
import { useLanguage } from "@/components/language-provider";
import { useChildDocuments } from "@/components/use-child-documents";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DICT } from "@/i18n/dictionaries";
import { messageFor } from "@/i18n/errors";
import {
  ApiError,
  announceDocument,
  createConversation,
  confirmDocumentFields,
  isReadDone,
  listMessages,
  sendMessageStream,
  uploadDocument,
  type ApiMessage,
  type ChatAction,
} from "@/lib/chat-api";
import { claimAnnounce, completeAnnounce, isAwaitingAnnounce, isUploadedNow, postponeAnnounce } from "@/lib/announce-queue";
import { isId, openConversation, useChatReset, readConversationId, writeConversationId } from "@/lib/selected-child";
import { wordDelayMs, wordPrefixes } from "@/lib/type-reply";
import { cn } from "@/lib/utils";

type ChatMessage = {
  id: string;
  role: "assistant" | "user";
  text: string;
  actions?: ChatAction[];
};

const WELCOME_ID = "welcome";

/** Текст кнопки сохраняется в истории сообщением родителя: показываем его по словарю, а не как записан. */
function isNoDocumentsReply(text: string): boolean {
  return Object.values(DICT).some((dict) => dict.noDocumentsChip === text);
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
  const chatEpoch = useChatReset();
  const requestedParam = useSearchParams().get("conversation");
  const requestedId = isId(requestedParam) ? requestedParam : undefined;
  const child = useChildSelection();
  const [messages, setMessages] = useState<ChatMessage[]>([{ id: WELCOME_ID, role: "assistant", text: "" }]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [typingId, setTypingId] = useState<string | null>(null);
  const [shown, setShown] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [canRetry, setCanRetry] = useState(false);
  const [retryText, setRetryText] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  /** разговор, историю которого уже показали: только в него бот объясняет документы */
  const [opened, setOpened] = useState<{ id: string; childId: string } | null>(null);
  const { documents, fields, isReading, refresh } = useChildDocuments(child.childId);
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
    setIsChecking(false);
    setPending(false);
  }

  useEffect(() => {
    typingRef.current = null;
  }, [requestedId]);

  const locked = pending || typingId !== null;
  const ready = opened !== null;
  const hasDocuments = documents.length > 0;
  const documentLine = uploading
    ? t.uploading
    : isReading || documents.some((document) => isReadDone(document) && isAwaitingAnnounce(document.id))
      ? t.docUploadedReading
      : documents.some((document) => isUploadedNow(document.id) && (document.status === "FAILED" || document.failureCode))
        ? t.docUnreadLine
        : null;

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
  }, [messages, shown, pending, isChecking, error, documentLine]);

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
    const childId = child.childId;
    if (child.phase !== "ready" || !childId) return;
    let cancelled = false;
    async function open(idForChild: string) {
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
        setOpened({ id, childId: idForChild });
        const hasUser = history.some((message) => message.role === "user");
        setMessages(hasUser ? [{ id: WELCOME_ID, role: "assistant", text: "" }, ...history] : history.length > 0 ? history : [{ id: WELCOME_ID, role: "assistant", text: "" }]);
        try {
          if (!cancelled) await refresh();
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
  }, [child.phase, child.childId, requestedId, chatEpoch, refresh]);

  const showAnnounced = useEffectEvent((conversation: string, messagesFromBot: ApiMessage[]) => {
    if (conversationId.current !== conversation) return;
    const incoming = messagesFromBot.flatMap((message) => {
      const chat = toChat(message);
      return chat ? [chat] : [];
    });
    setMessages((prev) => [...prev, ...incoming.filter((message) => !prev.some((known) => known.id === message.id))]);
    const reply = incoming.at(-1);
    if (reply && !busyRef.current && !typingRef.current) startTyping(reply.id, reply.text);
  });

  // прочитанный документ бот объясняет сам, по одному запросу на документ
  useEffect(() => {
    if (!opened || opened.childId !== child.childId) return;
    for (const document of documents) {
      if (!isReadDone(document) || !claimAnnounce(document.id)) continue;
      announceDocument(opened.id, document.id)
        .then((incoming) => {
          completeAnnounce(document.id);
          showAnnounced(opened.id, incoming);
        })
        .catch((announceError: unknown) => {
          postponeAnnounce(document.id);
          setErrorFallback("errorShowDocuments");
          setError(announceError);
        });
    }
  }, [documents, opened, child.childId]);

  const reading = documents.some((document) => document.status === "UPLOADED" || document.status === "PROCESSING");
  const waitingForFollowup = documents.length > 0 && !messages.some((message) => /יש עוד מסמכים|Есть ещё документы/.test(message.text));
  useEffect(() => {
    const childId = child.childId;
    if ((!reading && !waitingForFollowup) || child.phase !== "ready" || !childId) return;
    const timer = setInterval(() => {
      void refresh().catch(() => undefined);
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
  }, [reading, waitingForFollowup, child.phase, child.childId, refresh]);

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
    setIsChecking(false);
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
    setIsChecking(false);
    setRetryText(text);
    if (!retry) setMessages((prev) => [...prev, { id: `local-${Date.now()}`, role: "user", text }]);
    let gotMessages = false;
    try {
      await sendMessageStream(id, text, (event) => {
        if (event.event === "status") setIsChecking(true);
        if (event.event === "messages") {
          gotMessages = true;
          applyIncoming(event.messages.flatMap((message) => {
            const chat = toChat(message);
            return chat ? [chat] : [];
          }));
        }
        if (event.event === "error") {
          setIsChecking(false);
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
        setIsChecking(false);
        setPending(false);
        setErrorFallback("errorReply");
        setError(sendError);
        setCanRetry(true);
      }
    } finally {
      busyRef.current = false;
      setPending(false);
      // ответом в чате («да, внести») поля документа могли подтвердиться
      if (documents.length > 0) void refresh().catch(() => undefined);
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
    let fallback: "errorUpload" | "errorShowDocuments" = "errorUpload";
    try {
      for (const file of files) await uploadDocument(file, child.childId);
      fallback = "errorShowDocuments";
      await refresh();
    } catch (uploadError) {
      setErrorFallback(fallback);
      setError(uploadError);
      // часть файлов могла загрузиться до ошибки; её уже показали, повторный сбой списка не важен
      if (fallback === "errorUpload") await refresh().catch(() => undefined);
    } finally {
      setUploading(false);
    }
  }

  function handleConfirm(documentId: string) {
    setError(null);
    void confirmDocumentFields(documentId)
      .then(refresh)
      .catch((confirmError: unknown) => {
        setErrorFallback("errorShowDocuments");
        setError(confirmError);
      });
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
          const isChipReply = message.role === "user" && isNoDocumentsReply(message.text);
          // документ уже есть: «документов пока нет» на экране не оставляем (в истории на сервере реплика цела)
          if (isChipReply && hasDocuments) return null;
          const isTyping = message.id === typingId;
          const stored = isChipReply ? t.noDocumentsChip : message.text;
          const visible = message.id === WELCOME_ID ? t.welcome : isTyping ? shown : stored;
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
                  {/יש עוד מסמכים|Есть ещё документы/.test(message.text) ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={locked}
                      onClick={() => void submit(t.noMoreDocs)}
                    >
                      {t.noMoreDocs}
                    </Button>
                  ) : !hasDocuments ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={locked}
                      onClick={() => void submit(t.noDocumentsChip)}
                    >
                      {t.noDocumentsChip}
                    </Button>
                  ) : null}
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
        {documentLine && (
          <p role="status" className="self-center px-1 text-[13px] leading-5 text-muted-foreground">
            {documentLine}
          </p>
        )}
        {pending && !typingId && (
          <p className="self-start px-1 text-[13px] leading-5 text-muted-foreground">
            {isChecking ? t.checkingRights : t.typing}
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

      <DocumentReviewCard documents={documents} fields={fields} isDisabled={pending} onConfirm={handleConfirm} />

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
        <Input
          id="reply"
          name="reply"
          autoComplete="off"
          aria-label={t.replyLabel}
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
