"use client";

import { useEffect, useState } from "react";

import { BottomNav } from "@/components/bottom-nav";
import { ChildGate, useChildSelection } from "@/components/child-setup";
import { useLanguage } from "@/components/language-provider";
import { messageFor } from "@/i18n/errors";
import { formatDate } from "@/i18n/format";
import { listDocuments, type ApiDocument } from "@/lib/chat-api";

function fileKind(mime: string, photo: string, file: string): string {
  if (mime === "application/pdf") return "PDF";
  if (mime.startsWith("image/")) return photo;
  return file;
}

export function DocumentsView() {
  const { lang, t } = useLanguage();
  const child = useChildSelection();
  const [documents, setDocuments] = useState<ApiDocument[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const childId = child.childId;
    if (child.phase !== "ready" || !childId) return;
    let cancelled = false;
    async function load(id: string) {
      setLoading(true);
      setError(null);
      try {
        const rows = await listDocuments();
        if (!cancelled) setDocuments(rows.filter((row) => row.childId === id));
      } catch (loadError) {
        if (!cancelled) setError(loadError);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load(childId);
    return () => {
      cancelled = true;
    };
  }, [child.phase, child.childId, lang]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center px-5">
        <h1 className="text-[17px] font-bold">{t.docTitle}</h1>
      </header>
      <main className="flex flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto px-5 pt-1 pb-4">
        <ChildGate selection={child} />
        {child.phase === "ready" && loading && (
          <p className="text-[15px] text-muted-foreground" aria-live="polite">
            {t.loading}
          </p>
        )}
        {child.phase === "ready" && error !== null && (
          <p role="alert" className="rounded-2xl border border-warning-border bg-warning px-4 py-3 text-[15px] leading-[22px]">
            {messageFor(error, t, "errorLoadDocuments")}
          </p>
        )}
        {child.phase === "ready" && !loading && error === null && documents.length === 0 && (
          <p className="text-[15px] leading-[22px] text-muted-foreground">{t.docEmpty}</p>
        )}
        {child.phase === "ready" && !loading && error === null && documents.length > 0 && (
          <ul className="flex flex-col gap-2">
            {documents.map((document) => (
              <li key={document.id} className="rounded-2xl border bg-card px-4 py-3">
                <p className="text-[15px] font-semibold">{fileKind(document.mime, t.photo, t.file)}</p>
                <p className="text-sm text-muted-foreground">
                  {document.failureCode === "READER_UNAVAILABLE" ? t.docUnread : t.docStatus[document.status] ?? t.docGeneric}
                </p>
                <p className="text-sm text-muted-foreground">{formatDate(document.uploadedAt, lang)}</p>
              </li>
            ))}
          </ul>
        )}
      </main>
      <BottomNav />
    </div>
  );
}
