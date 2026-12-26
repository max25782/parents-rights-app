"use client";

import Link from "next/link";

import { AuthForm, AuthScreen } from "@/components/auth-form";
import { useT } from "@/components/language-provider";
import { FormIssue } from "@/i18n/errors";
import { forgotPassword, leaveTo, login, register, resetPassword, verifyEmail } from "@/lib/auth-api";

const PASSWORD_MIN = 10;

export function LoginView() {
  const t = useT();
  return (
    <AuthScreen title={t.auth.loginTitle}>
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

function linkToken(): string {
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
  if (!token) throw new FormIssue("errorLink");
  return token;
}
