"use client";

import Link from "next/link";
import { ListChecks, Mail, MessageSquareText, Route, ShieldCheck, Smartphone, type LucideIcon } from "lucide-react";

import { useT } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function WelcomeView() {
  const t = useT();
  const features: { icon: LucideIcon; title: string; text: string; tone?: "warning" }[] = [
    { icon: MessageSquareText, title: t.featureExplainTitle, text: t.featureExplainText },
    { icon: ListChecks, title: t.featureRightsTitle, text: t.featureRightsText },
    { icon: Route, title: t.featureStepsTitle, text: t.featureStepsText },
    { icon: ShieldCheck, title: t.featureAppealTitle, text: t.featureAppealText, tone: "warning" },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-[52px] shrink-0 items-center px-5">
        <span className="text-[17px] font-bold">{t.appName}</span>
      </header>

      <main className="flex flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto px-5 pt-2 pb-5">
        <section className="flex flex-col gap-2.5">
          <h1 className="text-[26px] leading-8 font-bold">{t.welcomeTitle}</h1>
          <p className="text-[15px] leading-[22px] text-muted-foreground">{t.welcomeLead}</p>
        </section>

        <ul className="flex flex-col gap-3.5">
          {features.map(({ icon: Icon, title, text, tone }) => (
            <li key={title} className="flex items-start gap-3.5">
              <span
                className={cn(
                  "flex size-10 shrink-0 items-center justify-center rounded-xl bg-secondary text-primary",
                  tone === "warning" && "bg-warning text-warning-foreground",
                )}
              >
                <Icon className="size-[22px]" aria-hidden />
              </span>
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-base leading-[22px] font-semibold">{title}</span>
                <span className="text-sm leading-5 text-muted-foreground">{text}</span>
              </div>
            </li>
          ))}
        </ul>

        <p className="rounded-xl border bg-card px-3.5 py-2.5 text-[13px] leading-[18px] text-muted-foreground">{t.welcomeNote}</p>

        <div className="mt-auto flex flex-col gap-2.5">
          {/* вход через Google и по телефону пока не подключён */}
          <Button asChild size="lg" className="h-[52px] text-base">
            <Link href="/register">
              <Mail aria-hidden />
              {t.continueEmail}
            </Link>
          </Button>
          <Button type="button" variant="outline" size="lg" className="h-[52px] text-base" disabled>
            {t.continueGoogle} ({t.auth.soon})
          </Button>
          <Button type="button" variant="outline" size="lg" className="h-[52px] text-base" disabled>
            <Smartphone aria-hidden />
            {t.continuePhone} ({t.auth.soon})
          </Button>

          <p className="mt-1 text-center text-[13px] leading-[18px] text-muted-foreground">{t.welcomeMailNote}</p>
          <p className="text-center text-sm leading-5">
            {t.haveAccount}{" "}
            <Link href="/login" className="font-semibold text-primary">
              {t.signIn}
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
}
