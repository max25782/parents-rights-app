"use client";

import { useEffect, useState, type FormEvent } from "react";

import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormIssue, messageFor } from "@/i18n/errors";
import { formatNumber } from "@/i18n/format";
import { addDiagnosis, createChild, forgetChild, listChildren, removeDiagnosis, updateChild, type ChildSummary } from "@/lib/chat-api";
import { clearConversationId, isoDate, markChatReset, readSelectedChildId, validateChild, writeSelectedChildId } from "@/lib/selected-child";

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

const selectClass =
  "flex h-12 w-full min-w-0 rounded-full border-[1.5px] border-input bg-card px-4 text-base text-foreground disabled:cursor-not-allowed disabled:opacity-50";

function factText(facts: Record<string, unknown> | undefined, key: string): string {
  const value = facts?.[key];
  return typeof value === "string" ? value : "";
}

function factNumber(facts: Record<string, unknown> | undefined, key: string): string {
  const value = facts?.[key];
  return typeof value === "number" ? String(value) : "";
}

function factBool(facts: Record<string, unknown> | undefined, key: string): string {
  const value = facts?.[key];
  if (value === true) return "yes";
  if (value === false) return "no";
  return "";
}

export function ChildCard({
  child,
  onCleared,
  onChanged,
}: {
  child: ChildSummary;
  onCleared: (child: ChildSummary) => void;
  onChanged?: () => void;
}) {
  const { lang, t } = useLanguage();
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [nickname, setNickname] = useState(child.nickname);
  const [birthDate, setBirthDate] = useState(child.birthDate ?? "");
  const [disability, setDisability] = useState(factNumber(child.facts, "disability_percent"));
  const [diagnosis, setDiagnosis] = useState(child.diagnoses?.find((item) => item.confirmedByParent)?.code ?? factText(child.facts, "diagnosis"));
  const [city, setCity] = useState(factText(child.facts, "residence"));
  const [supervision, setSupervision] = useState(factBool(child.facts, "needs_constant_supervision"));
  const [education, setEducation] = useState(factBool(child.facts, "studies_in_special_education"));
  const lines = rememberedLines(child, t, lang);
  const today = isoDate(new Date());
  const oldestDate = new Date();
  oldestDate.setFullYear(oldestDate.getFullYear() - 30);
  const oldest = isoDate(oldestDate);

  function openEdit() {
    setNickname(child.nickname);
    setBirthDate(child.birthDate ?? "");
    setDisability(factNumber(child.facts, "disability_percent"));
    setDiagnosis(child.diagnoses?.find((item) => item.confirmedByParent)?.code ?? factText(child.facts, "diagnosis"));
    setCity(factText(child.facts, "residence"));
    setSupervision(factBool(child.facts, "needs_constant_supervision"));
    setEducation(factBool(child.facts, "studies_in_special_education"));
    setEditing(true);
    setConfirming(false);
    setError(null);
  }

  async function forget() {
    setPending(true);
    setError(null);
    setToast(null);
    try {
      const cleared = await forgetChild(child.id);
      onCleared(cleared);
      clearConversationId(child.id);
      markChatReset();
      onChanged?.();
      setConfirming(false);
      setEditing(false);
      setToast(t.cleared);
    } catch (forgetError) {
      setToast(null);
      setError(forgetError);
    } finally {
      setPending(false);
    }
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = validateChild(nickname, birthDate);
    if (problem) {
      setError(new FormIssue(problem));
      return;
    }
    setPending(true);
    setError(null);
    try {
      const facts: Record<string, unknown> = {};
      if (disability.trim()) facts.disability_percent = Number(disability);
      if (diagnosis) facts.diagnosis = diagnosis;
      if (city) facts.residence = city;
      if (supervision === "yes") facts.needs_constant_supervision = true;
      if (supervision === "no") facts.needs_constant_supervision = false;
      if (education === "yes") facts.studies_in_special_education = true;
      if (education === "no") facts.studies_in_special_education = false;
      let saved = await updateChild(child.id, { nickname: nickname.trim(), birthDate, facts, replaceFacts: true });
      for (const item of saved.diagnoses ?? []) {
        if (item.code !== diagnosis) await removeDiagnosis(child.id, item.id);
      }
      if (diagnosis && !(saved.diagnoses ?? []).some((item) => item.code === diagnosis)) {
        await addDiagnosis(child.id, diagnosis);
      }
      saved = (await listChildren()).find((item) => item.id === child.id) ?? saved;
      onCleared(saved);
      onChanged?.();
      setEditing(false);
    } catch (saveError) {
      setError(saveError);
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-2xl border bg-card p-4">
      <h2 className="text-[15px] leading-5 font-semibold">{child.nickname.trim() || t.childFallback}</h2>
      {lines.length > 0 && <p className="text-[15px] leading-[22px] text-muted-foreground">{lines.join(", ")}</p>}
      {toast && (
        <p className="fixed inset-x-4 bottom-20 z-20 rounded-2xl border bg-card px-4 py-3 text-[15px] leading-[22px] shadow-sm" role="status">
          {toast}
        </p>
      )}
      {error !== null && (
        <p role="alert" className="rounded-2xl border border-warning-border bg-warning px-3 py-2 text-sm leading-5">
          {messageFor(error, t, editing ? "errorSaveChild" : "errorForget")}
        </p>
      )}
      {editing ? (
        <form onSubmit={(event) => void saveEdit(event)} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="edit-nickname">{t.childNickname}</Label>
            <Input id="edit-nickname" maxLength={40} required value={nickname} disabled={pending} onChange={(event) => setNickname(event.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="edit-birth-date">{t.birthDate}</Label>
            <Input id="edit-birth-date" type="date" required min={oldest} max={today} value={birthDate} disabled={pending} onChange={(event) => setBirthDate(event.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="edit-disability">{t.disabilityLabel}</Label>
            <Input id="edit-disability" inputMode="numeric" value={disability} disabled={pending} onChange={(event) => setDisability(event.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="edit-diagnosis">{t.diagnosisLabel}</Label>
            <select id="edit-diagnosis" className={selectClass} value={diagnosis} disabled={pending} onChange={(event) => setDiagnosis(event.target.value)}>
              <option value="">{t.fieldUnknown}</option>
              {Object.entries(t.diagnosis).map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="edit-city">{t.cityLabel}</Label>
            <select id="edit-city" className={selectClass} value={city} disabled={pending} onChange={(event) => setCity(event.target.value)}>
              <option value="">{t.fieldUnknown}</option>
              {Object.entries(t.city).map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="edit-supervision">{t.supervisionLabel}</Label>
            <select id="edit-supervision" className={selectClass} value={supervision} disabled={pending} onChange={(event) => setSupervision(event.target.value)}>
              <option value="">{t.fieldUnknown}</option>
              <option value="yes">{t.supervisionYes}</option>
              <option value="no">{t.supervisionNo}</option>
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="edit-education">{t.educationLabel}</Label>
            <select id="edit-education" className={selectClass} value={education} disabled={pending} onChange={(event) => setEducation(event.target.value)}>
              <option value="">{t.fieldUnknown}</option>
              <option value="yes">{t.classSpecial}</option>
              <option value="no">{t.classRegular}</option>
            </select>
          </div>
          <div className="flex gap-2">
            <Button type="submit" disabled={pending}>
              {pending ? t.saving : t.save}
            </Button>
            <Button type="button" variant="outline" disabled={pending} onClick={() => setEditing(false)}>
              {t.cancel}
            </Button>
          </div>
        </form>
      ) : confirming ? (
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
        <div className="flex flex-col gap-2">
          <Button type="button" variant="secondary" disabled={pending} onClick={() => setConfirming(true)}>
            {t.forget}
          </Button>
          <Button type="button" variant="outline" disabled={pending} onClick={openEdit}>
            {t.change}
          </Button>
        </div>
      )}
    </section>
  );
}

export function ChildGate({
  selection,
  onSelect,
  onChanged,
  withProfile = false,
}: {
  selection: ReturnType<typeof useChildSelection>;
  onSelect?: (id: string) => void;
  onChanged?: () => void;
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
    if (selected) return <ChildCard child={selected} onCleared={selection.replace} onChanged={onChanged} />;
  }
  return null;
}
