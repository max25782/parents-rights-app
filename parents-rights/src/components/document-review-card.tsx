"use client";

import { useState } from "react";

import { useT } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import type { Messages } from "@/i18n/messages";
import type { ApiDocument, DocumentField } from "@/lib/chat-api";

interface DocumentReviewCardProps {
  documents: ApiDocument[];
  fields: Record<string, DocumentField[]>;
  isDisabled: boolean;
  onConfirm: (documentId: string) => void;
}

/** «Проверьте, что мы прочитали»: все документы NEEDS_REVIEW, отдельно от переписки. */
export function DocumentReviewCard({ documents, fields, isDisabled, onConfirm }: DocumentReviewCardProps) {
  const t = useT();
  const [hidden, setHidden] = useState<string[]>([]);
  const reviews = documents
    .filter((document) => document.status === "NEEDS_REVIEW" && !hidden.includes(document.id))
    .map((document) => ({ id: document.id, rows: (fields[document.id] ?? []).filter(isReviewable) }))
    .filter((document) => document.rows.some((field) => !field.parentConfirmed));
  if (reviews.length === 0) return null;

  return (
    <section aria-labelledby="review-title" className="flex max-h-[40%] shrink-0 flex-col gap-3 overflow-y-auto border-t bg-card px-4 py-3">
      <h2 id="review-title" className="text-[15px] leading-5 font-semibold">
        {t.reviewTitle}
      </h2>
      {reviews.map((review) => (
        <div key={review.id} className="flex flex-col gap-2">
          <dl className="flex flex-col gap-1 text-[15px] leading-[22px]">
            {review.rows.map((field) => (
              <div key={field.id} className="flex flex-wrap gap-x-1.5">
                <dt className="text-muted-foreground">{t.field[field.fieldKey] ?? t.fieldGeneric}:</dt>
                <dd dir="auto" className="min-w-0 break-words">
                  {fieldValueText(field, t)}
                </dd>
              </div>
            ))}
          </dl>
          <div className="flex gap-2">
            <Button type="button" size="sm" disabled={isDisabled} onClick={() => onConfirm(review.id)}>
              {t.confirmField}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setHidden((ids) => [...ids, review.id])}>
              {t.hide}
            </Button>
          </div>
        </div>
      ))}
    </section>
  );
}

/** Пересказ письма читателем (целые предложения) озвучивает бот: в карточке его не повторяем. */
function isReviewable(field: DocumentField): boolean {
  return field.fieldKey !== "benefit" || (field.value !== "letter" && !/[.!?]$/.test(field.value.trim()));
}

function fieldValueText(field: DocumentField, t: Messages): string {
  const { fieldKey, value } = field;
  if (fieldKey === "diagnosis") return t.diagnosis[value] ?? (/^[a-z_]+$/.test(value) ? t.diagnosis.other : value);
  if (fieldKey === "disability_percent") return `${value}%`;
  if (fieldKey === "residence") return t.city[value] ?? value;
  if (fieldKey === "decision_date" && (value === "unknown" || value === "unrecognized")) return t.fieldValue.unrecognized ?? value;
  return t.fieldValue[value] ?? value;
}
