"use client";

import { useCallback, useEffect, useState } from "react";

import { getDocumentFields, isBeingRead, isReadDone, listDocuments, type ApiDocument, type DocumentField } from "@/lib/chat-api";

/** Документы выбранного ребёнка с прочитанными полями. Пока идёт разбор, перечитываются сами. */
export function useChildDocuments(childId: string | undefined) {
  const [rows, setRows] = useState<ApiDocument[]>([]);
  const [fields, setFields] = useState<Record<string, DocumentField[]>>({});
  // при смене ребёнка не показываем документы предыдущего, пока грузятся новые
  const documents = rows.filter((row) => row.childId === childId);
  const isReading = documents.some(isBeingRead);

  const refresh = useCallback(async () => {
    if (!childId) return;
    const next = (await listDocuments()).filter((row) => row.childId === childId);
    setRows(next);
    const detailed = await Promise.all(next.filter(isReadDone).map(async (row) => [row.id, await getDocumentFields(row.id)] as const));
    setFields(Object.fromEntries(detailed));
  }, [childId]);

  useEffect(() => {
    if (!isReading) return;
    const timer = setInterval(() => void refresh().catch(() => undefined), 3000);
    return () => clearInterval(timer);
  }, [isReading, refresh]);

  return { documents, fields, isReading, refresh };
}
