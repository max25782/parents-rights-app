"use client";

import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import { he } from "@/i18n/he";
import { dirOf, isLang, LANG_COOKIE, LANG_STORAGE, setApiLang, type Lang } from "@/i18n/lang";
import type { Messages } from "@/i18n/messages";
import { ru } from "@/i18n/ru";

const DICT: Record<Lang, Messages> = { he, ru };

interface LanguageValue {
  lang: Lang;
  t: Messages;
  setLang: (lang: Lang) => void;
}

const LanguageContext = createContext<LanguageValue | null>(null);

function writeChoice(lang: Lang) {
  document.documentElement.lang = lang;
  document.documentElement.dir = dirOf(lang);
  document.title = DICT[lang].appName;
  document.cookie = `${LANG_COOKIE}=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`;
  try {
    localStorage.setItem(LANG_STORAGE, lang);
  } catch {
    // Приватный режим может запретить localStorage. Выбор остаётся в cookie.
  }
}

const langListeners = new Set<() => void>();
let clientLang: Lang | null = null;

function subscribeLang(onStoreChange: () => void) {
  langListeners.add(onStoreChange);
  return () => langListeners.delete(onStoreChange);
}

function publishLang(lang: Lang) {
  clientLang = lang;
  for (const listener of langListeners) listener();
}

export function LanguageProvider({ initialLang, children }: { initialLang: Lang; children: ReactNode }) {
  const stored = useSyncExternalStore(subscribeLang, () => clientLang, () => null);
  const [chosen, setChosen] = useState<Lang | null>(null);
  const lang = chosen ?? stored ?? initialLang;
  setApiLang(lang);

  useEffect(() => {
    writeChoice(lang);
  }, [lang]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(LANG_STORAGE);
      if (isLang(saved)) publishLang(saved);
    } catch {
      // cookie уже задал язык
    }
  }, []);

  const value: LanguageValue = {
    lang,
    t: DICT[lang],
    setLang: (next) => {
      setChosen(next);
      publishLang(next);
    },
  };

  return (
    <LanguageContext.Provider value={value}>
      <div className="mx-auto flex h-dvh w-full max-w-[430px] flex-col overflow-hidden bg-background">
        <LanguageSwitch />
        {children}
      </div>
    </LanguageContext.Provider>
  );
}

export function useLanguage(): LanguageValue {
  const value = useContext(LanguageContext);
  if (!value) throw new Error("LanguageProvider is missing");
  return value;
}

export function useT(): Messages {
  return useLanguage().t;
}

export function LanguageSwitch() {
  const { lang, setLang, t } = useLanguage();

  return (
    <div className="flex h-11 shrink-0 items-center justify-end px-4" role="group" aria-label={t.languageLabel}>
      <div dir="ltr" className="flex items-center gap-1 rounded-full bg-card p-1 text-sm">
        <button
          type="button"
          aria-pressed={lang === "he"}
          className={lang === "he" ? "rounded-full bg-primary px-3 py-1 font-semibold text-primary-foreground" : "rounded-full px-3 py-1 text-muted-foreground"}
          onClick={() => setLang("he")}
        >
          עברית
        </button>
        <span aria-hidden className="text-muted-foreground">
          |
        </span>
        <button
          type="button"
          aria-pressed={lang === "ru"}
          className={lang === "ru" ? "rounded-full bg-primary px-3 py-1 font-semibold text-primary-foreground" : "rounded-full px-3 py-1 text-muted-foreground"}
          onClick={() => setLang("ru")}
        >
          Русский
        </button>
      </div>
    </div>
  );
}
