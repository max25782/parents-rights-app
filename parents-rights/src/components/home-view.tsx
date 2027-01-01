"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ArrowRight, ChevronRight, CircleAlert, Lock } from "lucide-react";

import { BottomNav } from "@/components/bottom-nav";
import { ChildGate, useChildSelection } from "@/components/child-setup";
import { useLanguage } from "@/components/language-provider";
import { UploadActions } from "@/components/upload-actions";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { messageFor } from "@/i18n/errors";
import { formatNumber } from "@/i18n/format";
import { createConversation, getOverview, type Overview } from "@/lib/chat-api";
import { writeConversationId, useChatReset } from "@/lib/selected-child";
import { cn } from "@/lib/utils";

export function HomeView() {
  const { lang, t } = useLanguage();
  const router = useRouter();
  const child = useChildSelection();
  const resetKey = useChatReset();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [errorFallback, setErrorFallback] = useState<"errorLoadPath" | "errorStartChat">("errorLoadPath");
  const [starting, setStarting] = useState(false);
  const [documentsTick, setDocumentsTick] = useState(0);

  async function startConversation() {
    const childId = child.childId;
    if (!childId || starting) return;
    setStarting(true);
    setError(null);
    try {
      const id = await createConversation(childId);
      writeConversationId(childId, id);
      router.push(`/chat?conversation=${id}`);
      setStarting(false);
    } catch (startError) {
      setErrorFallback("errorStartChat");
      setError(startError);
      setStarting(false);
    }
  }

  useEffect(() => {
    if (child.phase !== "ready") return;
    let cancelled = false;
    async function load() {
      try {
        const data = await getOverview();
        if (!cancelled) setOverview(data);
      } catch (loadError) {
        if (!cancelled) {
          setErrorFallback("errorLoadPath");
          setError(loadError);
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [child.phase, child.childId, documentsTick, resetKey, lang]);

  const steps = [
    {
      id: "talk",
      title: t.stepTalk,
      status: overview?.conversation.started ? t.started : t.notStarted,
      current: !overview?.conversation.started,
    },
    {
      id: "documents",
      title: t.stepDocuments,
      status: t.uploadedCount(formatNumber(overview?.documents.count ?? 0, lang)),
      current: false,
    },
    {
      id: "rights",
      title: t.stepRights,
      status: overview?.rights.calculated ? t.likelyCount(formatNumber(overview.rights.likely, lang)) : t.afterSteps,
      current: false,
    },
    { id: "apply", title: t.stepApply, status: t.later, current: false },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center justify-between px-5">
        <span className="min-w-0 truncate text-[17px] font-bold">{t.appName}</span>
        <Link href="/security" className="flex shrink-0 items-center gap-1.5 text-[13px] text-muted-foreground" title={t.auth.securityTitle}>
          <Lock className="size-4" aria-hidden />
          {t.filesEncrypted}
        </Link>
      </header>

      <main className="flex flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto px-5 pt-1 pb-3">
        <section className="flex flex-col gap-2">
          <h1 className="text-[26px] leading-8 font-bold">{t.homeTitle}</h1>
          <p className="text-[15px] leading-[22px] text-muted-foreground">{t.homeLead}</p>
        </section>

        <ChildGate selection={child} withProfile onChanged={() => setDocumentsTick((tick) => tick + 1)} />
        {error !== null && (
          <p role="alert" className="rounded-2xl border border-warning-border bg-warning px-4 py-3 text-[15px] leading-[22px]">
            {messageFor(error, t, errorFallback)}
          </p>
        )}

        <Button type="button" size="lg" disabled={child.phase !== "ready" || starting} onClick={() => void startConversation()}>
          {starting ? t.startingChat : t.startChat}
          <ArrowRight className="mirror-inline" aria-hidden />
        </Button>

        <Link href="/chat" className="flex items-center gap-3 rounded-2xl border border-warning-border bg-warning px-4 py-3.5">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-card text-warning-foreground">
            <CircleAlert className="size-[22px]" aria-hidden />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-base leading-[22px] font-semibold">{t.refusalTitle}</span>
            <span className="text-sm leading-5 text-muted-foreground">{t.refusalText}</span>
          </span>
          <ChevronRight className="mirror-inline size-5 shrink-0 text-warning-foreground" aria-hidden />
        </Link>

        <Card>
          <CardHeader>
            <CardTitle>{t.uploadTitle}</CardTitle>
            <CardDescription>{t.uploadText}</CardDescription>
          </CardHeader>
          <UploadActions key={resetKey} childId={child.childId} onUploaded={() => setDocumentsTick((tick) => tick + 1)} />
        </Card>

        <section className="flex flex-col gap-2">
          <h2 className="text-[15px] leading-5 font-semibold">{t.pathTitle}</h2>
          <ol className="rounded-2xl border bg-card px-4">
            {steps.map((step, index) => (
              <li key={step.id} className="flex h-11 items-center gap-3 border-b last:border-b-0">
                <span
                  className={cn(
                    "flex size-[26px] shrink-0 items-center justify-center rounded-full border-[1.5px] border-input text-[13px] font-bold text-muted-foreground",
                    step.current && "border-primary bg-primary text-primary-foreground",
                  )}
                >
                  {index + 1}
                </span>
                <span className={cn("min-w-0 flex-1 truncate text-[15px] font-medium", step.current && "font-semibold")}>{step.title}</span>
                <span className="shrink-0 text-[13px] text-muted-foreground">{step.status}</span>
              </li>
            ))}
          </ol>
        </section>

        <p className="text-[13px] leading-[18px] text-muted-foreground">{t.disclaimerHome}</p>
      </main>

      <BottomNav />
    </div>
  );
}
