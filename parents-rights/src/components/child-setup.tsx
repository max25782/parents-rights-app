"use client";

import { useEffect, useState, type FormEvent } from "react";

import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormIssue, messageFor } from "@/i18n/errors";
import { formatNumber } from "@/i18n/format";
import { clearChildFacts, createChild, listChildren, type ChildSummary } from "@/lib/chat-api";
import { isoDate, markChatReset, readSelectedChildId, validateChild, writeSelectedChildId } from "@/lib/selected-child";

export type ChildPhase = "loading" | "form" | "choose" | "ready" | "error";

export function useChildSelection(preferredId?: string) {
  const [phase, setPhase] = useState<ChildPhase>("loading");
  const [children, setChildren] = useState<ChildSummary[]>([]);
  const [childId, setChildId] = useState<string | undefined>();
  const [error, setError] = useState<unknown>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setPhase("loading");
      setError(null);
      try {
        const list = await listChildren();
        if (cancelled) return;
        setChildren(list);
        const preferred = preferredId && list.some((child) => child.id === preferredId) ? preferredId : undefined;
        const stored = readSelectedChildId();
        const remembered = stored && list.some((child) => child.id === stored) ? stored : undefined;
        const id = preferred ?? remembered ?? (list.length === 1 ? list[0].id : undefined);
        if (id) {
          writeSelectedChildId(id);
          setChildId(id);
          setPhase("ready");
          return;
        }
        setChildId(undefined);
        setPhase(list.length === 0 ? "form" : "choose");
      } catch (loadError) {
        if (cancelled) return;
        setError(loadError);
        setPhase("error");
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [preferredId, reloadKey]);

  function select(id: string) {
    writeSelectedChildId(id);
    setChildId(id);
    setPhase("ready");
    setError(null);
  }

  return {
    phase,
    children,
    childId,
    error,
    select,
    retry: () => setReloadKey((key) => key + 1),
    remember(child: ChildSummary) {
      writeSelectedChildId(child.id);
      setChildren((current) => (current.some((item) => item.id === child.id) ? current : [...current, child]));
      setChildId(child.id);
      setPhase("ready");
      setError(null);
    },
    replace(child: ChildSummary) {
      setChildren((current) => current.map((item) => (item.id === child.id ? { ...item, ...child } : item)));
    },
  };
}

export function ChildForm({ onCreated }: { onCreated: (child: ChildSummary) => void }) {
  const t = useLanguage().t;
  const [nickname, setNickname] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  const [{ today, oldest }] = useState(birthDateRange);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = validateChild(nickname, birthDate);
    if (problem) {
      setError(new FormIssue(problem));
      return;
    }
    setPending(true);
    setError(null);
    try {
      const child = await createChild({ nickname: nickname.trim(), birthDate });
      onCreated(child);
    } catch (submitError) {
      setError(submitError);
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-3 rounded-2xl border bg-card p-4">
      <h2 className="text-[15px] leading-5 font-semibold">{t.aboutChild}</h2>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="child-nickname">{t.childNickname}</Label>
        <Input
          id="child-nickname"
          name="nickname"
          autoComplete="off"
          maxLength={40}
          required
          value={nickname}
          disabled={pending}
          onChange={(event) => setNickname(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="child-birth-date">{t.birthDate}</Label>
        <Input
          id="child-birth-date"
          name="birthDate"
          type="date"
          required
          min={oldest}
          max={today}
          value={birthDate}
          disabled={pending}
          onChange={(event) => setBirthDate(event.target.value)}
        />
      </div>
      {error !== null && (
        <p role="alert" className="rounded-2xl border border-warning-border bg-warning px-3 py-2 text-sm leading-5">
          {messageFor(error, t, "errorSaveChild")}
        </p>
      )}
      <Button type="submit" disabled={pending}>
        {pending ? t.saving : t.save}
      </Button>
    </form>
  );
}

export function ChildChoices({
  options,
  onChoose,
}: {
  options: ChildSummary[];
  onChoose: (id: string) => void;
}) {
  const t = useLanguage().t;
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-[15px] leading-5 font-semibold">{t.whoToShow}</h2>
      <ul className="flex flex-col gap-2">
        {options.map((child) => (
          <li key={child.id}>
            <Button type="button" variant="outline" className="w-full" onClick={() => onChoose(child.id)}>
              {child.nickname.trim() || t.childFallback}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function birthDateRange(): { today: string; oldest: string } {
  const now = new Date();
  return { today: isoDate(now), oldest: isoDate(new Date(now.getTime() - 30 * 365.25 * 86_400_000)) };
}

function ageYears(birthDate: string): number | null {
  const born = new Date(`${birthDate}T00:00:00Z`).getTime();
  if (Number.isNaN(born)) return null;
  return Math.floor((Date.now() - born) / 86_400_000 / 365.25);
}

function rememberedLines(child: ChildSummary, t: ReturnType<typeof useLanguage>["t"], lang: ReturnType<typeof useLanguage>["lang"]): string[] {
  const facts = child.facts ?? {};
  const lines: string[] = [];
  if (child.birthDate) {
    const years = ageYears(child.birthDate);
    if (years !== null) lines.push(t.ageLine(years, formatNumber(years, lang)));
  }
  if (typeof facts.disability_percent === "number") lines.push(t.disabilityLine(formatNumber(facts.disability_percent, lang)));
  const diagnosisCode = child.diagnoses?.find((item) => item.confirmedByParent)?.code ?? (typeof facts.diagnosis === "string" ? facts.diagnosis : undefined);
  if (diagnosisCode && t.diagnosis[diagnosisCode]) lines.push(t.diagnosis[diagnosisCode]);
  if (facts.needs_constant_supervision === true) lines.push(t.supervisionYes);
  else if (facts.needs_constant_supervision === false) lines.push(t.supervisionNo);
  if (facts.studies_in_special_education === true) lines.push(t.classSpecial);
  else if (facts.studies_in_special_education === false) lines.push(t.classRegular);
  if (typeof facts.residence === "string" && t.city[facts.residence]) lines.push(t.city[facts.residence]);
  return lines;
}

export function ChildCard({
  child,
  onCleared,
}: {
  child: ChildSummary;
  onCleared: (child: ChildSummary) => void;
}) {
  const { lang, t } = useLanguage();
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [cleared, setCleared] = useState(false);
  const lines = rememberedLines(child, t, lang);

  async function forget() {
    setPending(true);
    setError(null);
    try {
      onCleared(await clearChildFacts(child.id));
      markChatReset();
      setCleared(true);
      setConfirming(false);
    } catch (forgetError) {
      setCleared(false);
      setError(forgetError);
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-2xl border bg-card p-4">
      <h2 className="text-[15px] leading-5 font-semibold">{child.nickname.trim() || t.childFallback}</h2>
      {lines.length > 0 && <p className="text-[15px] leading-[22px] text-muted-foreground">{lines.join(", ")}</p>}
      {cleared && (
        <p className="text-[15px] leading-[22px]" role="status">
          {t.cleared}
        </p>
      )}
      {error !== null && (
        <p role="alert" className="rounded-2xl border border-warning-border bg-warning px-3 py-2 text-sm leading-5">
          {messageFor(error, t, "errorForget")}
        </p>
      )}
      {confirming ? (
        <div role="dialog" aria-modal="true" aria-labelledby="forget-title" className="flex flex-col gap-3 rounded-xl border bg-background p-3">
          <p id="forget-title" className="text-[15px] leading-[22px]">
            {t.forgetAsk}
          </p>
          <div className="flex gap-2">
            <Button type="button" disabled={pending} onClick={() => void forget()}>
              {pending ? t.forgetting : t.forgetYes}
            </Button>
            <Button type="button" variant="outline" disabled={pending} onClick={() => setConfirming(false)}>
              {t.cancel}
            </Button>
          </div>
        </div>
      ) : (
        <Button type="button" variant="secondary" disabled={pending} onClick={() => setConfirming(true)}>
          {t.forget}
        </Button>
      )}
    </section>
  );
}

export function ChildGate({
  selection,
  onSelect,
  withProfile = false,
}: {
  selection: ReturnType<typeof useChildSelection>;
  onSelect?: (id: string) => void;
  withProfile?: boolean;
}) {
  const t = useLanguage().t;
  if (selection.phase === "loading") {
    return (
      <p className="text-[15px] text-muted-foreground" aria-live="polite">
        {t.loading}
      </p>
    );
  }
  if (selection.phase === "error") {
    return (
      <div className="flex flex-col gap-3" role="alert">
        <p className="rounded-2xl border border-warning-border bg-warning px-4 py-3 text-[15px] leading-[22px]">
          {messageFor(selection.error, t, "errorLoadChildren")}
        </p>
        <Button type="button" variant="outline" onClick={selection.retry}>
          {t.retry}
        </Button>
      </div>
    );
  }
  if (selection.phase === "form") {
    return <ChildForm onCreated={selection.remember} />;
  }
  if (selection.phase === "choose") {
    return (
      <ChildChoices
        options={selection.children}
        onChoose={(id) => {
          selection.select(id);
          onSelect?.(id);
        }}
      />
    );
  }
  if (withProfile && selection.childId) {
    const selected = selection.children.find((item) => item.id === selection.childId);
    if (selected) return <ChildCard child={selected} onCleared={selection.replace} />;
  }
  return null;
}
