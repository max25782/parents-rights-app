"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";

import { AuthForm, AuthScreen } from "@/components/auth-form";
import { GoogleButton } from "@/components/google-button";
import { useT } from "@/components/language-provider";
import { FormIssue, messageFor } from "@/i18n/errors";
import { ApiError } from "@/lib/api-error";
import { forgotPassword, leaveTo, login, register, resetPassword, verifyEmail } from "@/lib/auth-api";

const PASSWORD_MIN = 10;

export function LoginView() {
  const t = useT();
  // вход через Google возвращает сюда с кодом ошибки в #фрагменте
  const failure = useSyncExternalStore(subscribeHash, hashError, () => null);
  return (
    <AuthScreen title={t.auth.loginTitle}>
      {failure && (
        <p role="alert" className="rounded-2xl border border-warning-border bg-warning px-4 py-3 text-[15px] leading-[22px]">
          {messageFor(new ApiError(400, "", failure), t, "errorAuth")}
        </p>
      )}
      <AuthForm
        fields={[
          { name: "email", label: t.auth.email, type: "email", autoComplete: "email" },
          { name: "password", label: t.auth.password, type: "password", autoComplete: "current-password" },
        ]}
        submitLabel={t.signIn}
        onSubmit={async ({ email, password }) => {
          await login(email, password);
          leaveTo("/home");
        }}
      />
      <GoogleButton />
      <AuthLink href="/forgot-password" label={t.auth.forgotLink} />
      <AuthLink href="/register" label={t.auth.registerLink} />
    </AuthScreen>
  );
}

export function RegisterView() {
  const t = useT();
  return (
    <AuthScreen title={t.auth.registerTitle} lead={t.auth.passwordHint}>
      <AuthForm
        fields={[
          { name: "email", label: t.auth.email, type: "email", autoComplete: "email" },
          { name: "password", label: t.auth.password, type: "password", autoComplete: "new-password", minLength: PASSWORD_MIN },
        ]}
        submitLabel={t.auth.registerSubmit}
        onSubmit={async ({ email, password }) => {
          await register(email, password);
          return t.auth.checkMail;
        }}
      />
      <GoogleButton />
      <AuthLink href="/login" label={t.signIn} />
    </AuthScreen>
  );
}

export function ForgotPasswordView() {
  const t = useT();
  return (
    <AuthScreen title={t.auth.forgotTitle}>
      <AuthForm
        fields={[{ name: "email", label: t.auth.email, type: "email", autoComplete: "email" }]}
        submitLabel={t.auth.forgotSubmit}
        onSubmit={async ({ email }) => {
          await forgotPassword(email);
          return t.auth.checkMail;
        }}
      />
      <AuthLink href="/login" label={t.signIn} />
    </AuthScreen>
  );
}

export function ResetPasswordView() {
  const t = useT();
  return (
    <AuthScreen title={t.auth.resetTitle} lead={t.auth.passwordHint}>
      <AuthForm
        fields={[{ name: "password", label: t.auth.newPassword, type: "password", autoComplete: "new-password", minLength: PASSWORD_MIN }]}
        submitLabel={t.auth.resetSubmit}
        onSubmit={async ({ password }) => {
          await resetPassword(linkToken(), password);
          return t.auth.passwordChanged;
        }}
      />
      <AuthLink href="/login" label={t.signIn} />
    </AuthScreen>
  );
}

/** Подтверждаем по кнопке: почтовые сканеры, открывающие ссылки, не тратят токен. */
export function VerifyEmailView() {
  const t = useT();
  return (
    <AuthScreen title={t.auth.verifyTitle}>
      <AuthForm
        fields={[]}
        submitLabel={t.auth.verifySubmit}
        onSubmit={async () => {
          await verifyEmail(linkToken());
          return t.auth.emailVerified;
        }}
      />
      <AuthLink href="/login" label={t.signIn} />
    </AuthScreen>
  );
}

function AuthLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="text-center text-sm font-semibold text-primary">
      {label}
    </Link>
  );
}

function subscribeHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

function hashError(): string | null {
  return new URLSearchParams(window.location.hash.slice(1)).get("error");
}

function linkToken(): string {
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
  if (!token) throw new FormIssue("errorLink");
  return token;
}
