import { cookies } from "next/headers";

import { LanguageProvider } from "@/components/language-provider";
import { isLang, LANG_COOKIE, type Lang } from "@/i18n/lang";

export async function LangFrame({ children }: { children: React.ReactNode }) {
  const value = (await cookies()).get(LANG_COOKIE)?.value;
  const lang: Lang = isLang(value) ? value : "he";
  return <LanguageProvider initialLang={lang}>{children}</LanguageProvider>;
}
