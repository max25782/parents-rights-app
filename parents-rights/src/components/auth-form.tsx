"use client";

import { useState, type FormEvent, type ReactNode } from "react";

import { useT } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { messageFor } from "@/i18n/errors";

export function AuthScreen({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) {
  return (
    <main className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pt-2 pb-5">
      <section className="flex flex-col gap-2">
        <h1 className="text-[26px] leading-8 font-bold">{title}</h1>
        {lead && <p className="text-[15px] leading-[22px] text-muted-foreground">{lead}</p>}
      </section>
      {children}
    </main>
  );
}

export function AuthForm({ fields, submitLabel, onSubmit }: AuthFormProps) {
  const t = useT();
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const message = await onSubmit(values);
      // страница сохраняется при переходах, пароль в полях не оставляем
      form.reset();
      if (message) setNotice(message);
    } catch (submitError) {
      setError(submitError);
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="flex flex-col gap-3" onSubmit={(event) => void handleSubmit(event)}>
      {fields.map(({ label, ...field }) => (
        <div key={field.name} className="flex flex-col gap-1.5">
          <Label htmlFor={field.name}>{label}</Label>
          <Input {...field} id={field.name} required dir="ltr" />
        </div>
      ))}
      {error !== null && (
        <p role="alert" className="rounded-2xl border border-warning-border bg-warning px-4 py-3 text-[15px] leading-[22px]">
          {messageFor(error, t, "errorAuth")}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-2xl bg-secondary px-4 py-3 text-[15px] leading-[22px]">
          {notice}
        </p>
      )}
      <Button type="submit" size="lg" disabled={pending}>
        {submitLabel}
      </Button>
    </form>
  );
}

interface AuthField {
  name: string;
  label: string;
  type: "email" | "password" | "text";
  autoComplete: string;
  minLength?: number;
}

interface AuthFormProps {
  fields: AuthField[];
  submitLabel: string;
  /** вернёт текст, чтобы показать его под формой */
  onSubmit: (values: Record<string, string>) => Promise<string | void>;
}
