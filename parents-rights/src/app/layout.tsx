import type { Metadata, Viewport } from "next";
import Script from "next/script";
import { Suspense } from "react";
import "@fontsource-variable/inter";

import { LangFrame } from "@/components/lang-frame";
import "./globals.css";

const langBoot = `(function(){try{var stored=localStorage.getItem("parents-rights-lang");var match=document.cookie.match(/(?:^|; )lang=(he|ru)/);var nav=(navigator.language||"").toLowerCase();var lang=stored==="he"||stored==="ru"?stored:match?match[1]:nav.indexOf("ru")===0?"ru":"he";var root=document.documentElement;root.lang=lang;root.dir=lang==="he"?"rtl":"ltr";document.title=lang==="he"?"עוזר לזכויות":"Помощник по правам";}catch(e){}})();`;

export const metadata: Metadata = {
  title: "עוזר לזכויות",
  description: "עוזרים להורים להבין את הזכויות של הילד ולעבור את הדרך צעד אחר צעד.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#1d5fd1",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="he" dir="rtl" className="h-full" suppressHydrationWarning>
      <body className="min-h-full overflow-x-hidden">
        <Script id="lang-boot" strategy="beforeInteractive">
          {langBoot}
        </Script>
        <Suspense fallback={<div className="mx-auto h-dvh w-full max-w-[430px] bg-background" />}>
          <LangFrame>{children}</LangFrame>
        </Suspense>
      </body>
    </html>
  );
}
