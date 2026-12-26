"use client";

import Image from "next/image";
import { useEffect, useLayoutEffect, useState } from "react";

import { AuthForm, AuthScreen } from "@/components/auth-form";
import { BottomNav } from "@/components/bottom-nav";
import { GoogleButton } from "@/components/google-button";
import { useT } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { messageFor } from "@/i18n/errors";
import { enableTotp, getMe, leaveTo, logout, setupTotp, verifyTotp, type Me, type TotpSetup } from "@/lib/auth-api";

export function SecurityView() {
  const t = useT();
  const [me, setMe] = useState<Me | null>(null);
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let cancelled = false;
    getMe().then(
      (data) => !cancelled && setMe(data),
      (loadError: unknown) => !cancelled && setError(loadError),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // уходя со страницы, убираем секрет и резервные коды
  useLayoutEffect(
    () => () => {
      setSetup(null);
      setRecoveryCodes(null);
    },
    [],
  );

  const codeField = { name: "code", label: t.auth.code, type: "text" as const, autoComplete: "one-time-code" };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AuthScreen title={t.auth.securityTitle} lead={me?.email ?? undefined}>
        {error !== null && (
          <p role="alert" className="rounded-2xl border border-warning-border bg-warning px-4 py-3 text-[15px] leading-[22px]">
            {messageFor(error, t, "errorAuth")}
          </p>
        )}

        {recoveryCodes ? (
          <section className="flex flex-col gap-3">
            <p className="text-[15px] leading-[22px]">{t.auth.recoveryHint}</p>
            <ul dir="ltr" className="grid gap-1 rounded-2xl border bg-card p-4 font-mono text-sm">
              {recoveryCodes.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
            <Button type="button" size="lg" onClick={() => leaveTo(nextPath())}>
              {t.auth.recoverySaved}
            </Button>
          </section>
        ) : me && !me.totpEnabled ? (
          setup ? (
            <section key="enable" className="flex flex-col gap-3">
              <p className="text-[15px] leading-[22px]">{t.auth.scanHint}</p>
              <Image src={setup.qr} alt="QR" width={180} height={180} unoptimized className="self-center rounded-xl" />
              <code dir="ltr" className="self-center break-all text-center text-sm">
                {setup.secret}
              </code>
              <a href={setup.otpauthUrl} className="text-center text-sm font-semibold text-primary">
                {t.auth.openAuthenticator}
              </a>
              <AuthForm fields={[codeField]} submitLabel={t.auth.enableTotp} onSubmit={async ({ code }) => setRecoveryCodes(await enableTotp(code))} />
            </section>
          ) : (
            <section key="setup" className="flex flex-col gap-3">
              <p className="text-[15px] leading-[22px]">{t.auth.totpWhy}</p>
              <AuthForm
                fields={me.hasPassword ? [{ name: "password", label: t.auth.password, type: "password", autoComplete: "current-password" }] : []}
                submitLabel={t.auth.setupTotp}
                onSubmit={async ({ password }) => setSetup(await setupTotp(password))}
              />
              {/* без пароля сервер требует свежий вход: эта кнопка даёт его */}
              {!me.hasPassword && <GoogleButton />}
            </section>
          )
        ) : me && !me.mfaPassed ? (
          <section key="verify" className="flex flex-col gap-3">
            <p className="text-[15px] leading-[22px]">{t.auth.verifyHint}</p>
            <AuthForm
              fields={[codeField]}
              submitLabel={t.auth.confirm}
              onSubmit={async ({ code }) => {
                await verifyTotp(code.trim());
                leaveTo(nextPath());
              }}
            />
          </section>
        ) : me ? (
          <p className="rounded-2xl bg-secondary px-4 py-3 text-[15px]">{t.auth.totpOn}</p>
        ) : null}

        {me && (
          <Button type="button" variant="outline" className="mt-auto" onClick={() => void logout().catch(setError)}>
            {t.auth.logout}
          </Button>
        )}
      </AuthScreen>
      <BottomNav />
    </div>
  );
}

/** Куда вернуться после кода: только путь внутри приложения. */
function nextPath(): string {
  const next = new URLSearchParams(window.location.search).get("next") ?? "/home";
  const target = new URL(next, window.location.origin);
  return target.origin === window.location.origin ? target.pathname : "/home";
}
