"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { BottomNav } from "@/components/bottom-nav";
import { ChildGate, useChildSelection } from "@/components/child-setup";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { messageFor } from "@/i18n/errors";
import { formatAmount, formatDate, pickText } from "@/i18n/format";
import type { Lang } from "@/i18n/lang";
import type { Messages } from "@/i18n/messages";
import {
  ApiError,
  getRights,
  type RightsBenefit,
  type RightsHowTo,
  type RightsQuestion,
  type RightsResponse,
  type RightsSource,
} from "@/lib/chat-api";
import { clearSelectedChildId } from "@/lib/selected-child";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function childIdFrom(value: string | undefined): string | undefined {
  return value && UUID.test(value) ? value : undefined;
}

function asText(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function safeHttp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") return url.toString();
  } catch {
    return null;
  }
  return null;
}

function issuer(benefit: RightsBenefit, t: Messages): string | null {
  const providerKey = benefit.provider ?? "";
  const place = t.provider[benefit.jurisdiction];
  const generic = providerKey === "municipal" || providerKey === "municipality" || providerKey === "local-authority";
  if (generic && place) return place;
  const provider = providerKey ? (t.provider[providerKey] ?? benefit.provider) : null;
  if (provider && place && provider !== place && benefit.jurisdiction !== "national") {
    return `${provider}, ${place}`;
  }
  return provider ?? place ?? null;
}

function benefitTitle(benefit: RightsBenefit, lang: Lang, fallback: string): string {
  return pickText(lang, benefit.nameHe, benefit.nameRu) ?? fallback;
}

function applyLines(items: RightsHowTo[], t: Messages): { text: string; url: string | null }[] {
  return items.flatMap((item) => {
    const text = asText(item.text);
    const kind = typeof item.kind === "string" ? t.applyKind[item.kind] : undefined;
    const line = [text, kind].filter(Boolean).join(" · ");
    const url = safeHttp(item.url);
    if (!line && !url) return [];
    return [{ text: line || t.link, url }];
  });
}

function sourceLines(items: RightsSource[], fallback: string): { text: string; url: string }[] {
  return items.flatMap((item) => {
    const url = safeHttp(item.url);
    if (!url) return [];
    return [{ text: asText(item.quote) ?? fallback, url }];
  });
}

function BenefitCard({ benefit }: { benefit: RightsBenefit }) {
  const { lang, t } = useLanguage();
  const title = benefitTitle(benefit, lang, t.benefitFallback);
  const who = issuer(benefit, t);
  const amounts = benefit.amounts.flatMap((amount) => {
    const value = formatAmount(amount.value, lang);
    const label = asText(amount.label);
    if (!value && !label) return [];
    const rawAsOf = asText(amount.asOf);
    const asOf = rawAsOf ? formatDate(rawAsOf, lang) : null;
    return [{ label: label ?? t.amountLabel, value: value ?? "", asOf }];
  });
  const howTo = applyLines(benefit.howToApply ?? [], t);
  const documents = (benefit.requiredDocuments ?? []).flatMap((item) => {
    const text = asText(item.text);
    return text ? [text] : [];
  });
  const deadlines = (benefit.deadlines ?? []).flatMap((item) => {
    const text = asText(item.text);
    return text ? [text] : [];
  });
  const sources = sourceLines(benefit.sources ?? [], t.sourceFallback);

  return (
    <article className="flex flex-col gap-3 rounded-2xl border bg-card p-4">
      <header className="flex flex-col gap-1">
        <h3 dir="auto" className="text-[17px] leading-[22px] font-semibold break-words">{title}</h3>
        {who && (
          <p dir="auto" className="text-sm leading-5 break-words text-muted-foreground">
            {who}
          </p>
        )}
      </header>
      {amounts.length > 0 && (
        <section className="flex flex-col gap-1">
          <h4 className="text-[13px] font-semibold text-muted-foreground">{t.amounts}</h4>
          <ul className="flex flex-col gap-1 text-[15px] leading-5">
            {amounts.map((amount, index) => (
              <li key={`${amount.label}-${index}`} dir="auto" className="break-words">
                <span className="font-medium">{amount.label}</span>
                {amount.value ? `: ${amount.value}` : ""}
                {amount.asOf ? ` (${t.asOf(amount.asOf)})` : ""}
              </li>
            ))}
          </ul>
        </section>
      )}
      {howTo.length > 0 && <TextSection title={t.howTo} lines={howTo} />}
      {documents.length > 0 && <PlainSection title={t.documentsSection} lines={documents} />}
      {deadlines.length > 0 && <PlainSection title={t.deadlines} lines={deadlines} />}
      {sources.length > 0 && <TextSection title={t.sources} lines={sources} />}
    </article>
  );
}

function PlainSection({ title, lines }: { title: string; lines: string[] }) {
  return (
    <section className="flex flex-col gap-1">
      <h4 className="text-[13px] font-semibold text-muted-foreground">{title}</h4>
      <ul className="flex list-disc flex-col gap-1 ps-5 text-[15px] leading-5">
        {lines.map((line, index) => (
          <li key={`${title}-${index}`} dir="auto" className="break-words">
            {line}
          </li>
        ))}
      </ul>
    </section>
  );
}

function TextSection({
  title,
  lines,
}: {
  title: string;
  lines: { text: string; url: string | null }[];
}) {
  return (
    <section className="flex flex-col gap-1">
      <h4 className="text-[13px] font-semibold text-muted-foreground">{title}</h4>
      <ul className="flex list-disc flex-col gap-1 ps-5 text-[15px] leading-5">
        {lines.map((line, index) => (
          <li key={`${title}-${index}`} dir="auto" className="break-words">
            {line.url ? (
              <a href={line.url} target="_blank" rel="noreferrer" className="font-medium text-primary underline-offset-2 hover:underline">
                {line.text}
              </a>
            ) : (
              line.text
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function BenefitGroup({ title, benefits }: { title: string; benefits: RightsBenefit[] }) {
  if (benefits.length === 0) return null;
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-[15px] leading-5 font-semibold">{title}</h2>
      {benefits.map((benefit) => (
        <BenefitCard key={benefit.slug} benefit={benefit} />
      ))}
    </section>
  );
}

function Questions({ questions }: { questions: RightsQuestion[] }) {
  const { lang, t } = useLanguage();
  const lines = questions.flatMap((question) => {
    const text = pickText(lang, question.questionHe, question.questionRu);
    return text ? [text] : [];
  });
  if (lines.length === 0) return null;
  return (
    <section className="flex flex-col gap-3 rounded-2xl border bg-card p-4">
      <h2 className="text-[15px] leading-5 font-semibold">{t.clarify}</h2>
      <ul className="flex list-disc flex-col gap-1 ps-5 text-[15px] leading-[22px]">
        {lines.map((line, index) => (
          <li key={`${line}-${index}`} dir="auto" className="break-words">
            {line}
          </li>
        ))}
      </ul>
      <Button asChild variant="secondary" size="sm">
        <Link href="/chat">{t.answerInChat}</Link>
      </Button>
    </section>
  );
}

function RightsShell({ children }: { children: ReactNode }) {
  const t = useLanguage().t;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center px-5">
        <h1 className="text-[17px] font-bold">{t.rightsTitle}</h1>
      </header>
      <main className="flex flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto px-5 pt-1 pb-4">{children}</main>
      <BottomNav />
    </div>
  );
}

export function RightsFallback() {
  const t = useLanguage().t;
  return (
    <RightsShell>
      <p className="text-[15px] text-muted-foreground" aria-live="polite">
        {t.loading}
      </p>
    </RightsShell>
  );
}

export function RightsView() {
  const { lang, t } = useLanguage();
  const router = useRouter();
  const queryChildId = childIdFrom(useSearchParams().get("childId") ?? undefined);
  const child = useChildSelection(queryChildId);
  const [rights, setRights] = useState<RightsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [missingChild, setMissingChild] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const id = child.childId;
    if (child.phase !== "ready" || !id) return;
    if (id !== queryChildId) router.replace(`/rights?childId=${id}`);
    let cancelled = false;
    async function load(childId: string) {
      setLoading(true);
      setError(null);
      setMissingChild(false);
      try {
        const data = await getRights(childId);
        if (!cancelled) setRights(data);
      } catch (loadError) {
        if (cancelled) return;
        setRights(null);
        if (loadError instanceof ApiError && loadError.status === 404) {
          clearSelectedChildId();
          setMissingChild(true);
          return;
        }
        setError(loadError);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load(id);
    return () => {
      cancelled = true;
    };
  }, [child.phase, child.childId, queryChildId, reloadKey, router, lang]);

  const likely = rights?.benefits.filter((benefit) => benefit.verdict === "likely") ?? [];
  const unknown = rights?.benefits.filter((benefit) => benefit.verdict === "unknown") ?? [];
  const showCards = likely.length > 0 || unknown.length > 0;
  const note = rights ? pickText(lang, rights.noteHe, rights.noteRu) : null;
  const disclaimer = rights ? pickText(lang, rights.disclaimerHe, rights.disclaimerRu) : null;

  return (
    <RightsShell>
      {child.phase !== "ready" && <ChildGate selection={child} onSelect={(id) => router.replace(`/rights?childId=${id}`)} />}
      {child.phase === "ready" && loading && (
        <p className="text-[15px] text-muted-foreground" aria-live="polite">
          {t.loading}
        </p>
      )}
      {child.phase === "ready" && !loading && (error !== null || missingChild) && (
        <div className="flex flex-col gap-3" role="alert">
          <p className="rounded-2xl border border-warning-border bg-warning px-4 py-3 text-[15px] leading-[22px]">
            {missingChild ? t.errorChildMissing : messageFor(error, t, "errorLoadRights")}
          </p>
          <Button type="button" variant="outline" onClick={() => setReloadKey((key) => key + 1)}>
            {t.retry}
          </Button>
        </div>
      )}
      {child.phase === "ready" && !loading && error === null && !missingChild && rights && (
        <>
          {!showCards && (
            <section className="flex flex-col gap-3">
              <p className="text-[15px] leading-[22px]">{t.rightsEmpty}</p>
              <Button asChild>
                <Link href="/chat">{t.rightsTalk}</Link>
              </Button>
            </section>
          )}
          <BenefitGroup title={t.likelyTitle} benefits={likely} />
          <BenefitGroup title={t.unknownTitle} benefits={unknown} />
          <Questions questions={rights.questions} />
          {note && <p dir="auto" className="text-[13px] leading-[18px] break-words text-muted-foreground">{note}</p>}
          {disclaimer && <p dir="auto" className="text-[13px] leading-[18px] break-words text-muted-foreground">{disclaimer}</p>}
        </>
      )}
    </RightsShell>
  );
}
