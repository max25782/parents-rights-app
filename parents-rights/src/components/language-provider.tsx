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

function applyChoice(lang: Lang) {
  document.documentElement.lang = lang;
  document.documentElement.dir = dirOf(lang);
  document.title = DICT[lang].appName;
  document.cookie = `${LANG_COOKIE}=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

function storedLang(): Lang | null {
  try {
    const stored = localStorage.getItem(LANG_STORAGE);
    return isLang(stored) ? stored : null;
  } catch {
    // Приватный режим может запретить localStorage. Выбор остаётся в cookie.
    return null;
  }
}

function subscribeStoredLang(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

export function LanguageProvider({ initialLang, children }: { initialLang: Lang; children: ReactNode }) {
  const [chosen, setChosen] = useState<Lang | null>(null);
  const stored = useSyncExternalStore(subscribeStoredLang, storedLang, () => null);
  const lang = chosen ?? stored ?? initialLang;
  setApiLang(lang);

  useEffect(() => {
    applyChoice(lang);
  }, [lang]);

  function setLang(next: Lang) {
    setChosen(next);
    try {
      localStorage.setItem(LANG_STORAGE, next);
    } catch {
      // см. storedLang
    }
  }

  const value: LanguageValue = { lang, t: DICT[lang], setLang };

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
