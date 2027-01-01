"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { Camera, FileText, Upload, X } from "lucide-react";

import { useT } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { messageFor } from "@/i18n/errors";
import { closeDocumentBatch, uploadDocument } from "@/lib/chat-api";

export function UploadActions({ childId, onUploaded }: { childId?: string; onUploaded?: () => void }) {
  const t = useT();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [needsChild, setNeedsChild] = useState(false);
  const [pending, setPending] = useState(false);

  async function handleChange(event: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (picked.length === 0) return;
    if (!childId) {
      setNeedsChild(true);
      setError(null);
      return;
    }
    setNeedsChild(false);
    setPending(true);
    setError(null);
    try {
      for (const file of picked) await uploadDocument(file, childId);
      setFiles((prev) => [...prev, ...picked.map((file) => file.name)]);
      onUploaded?.();
    } catch (attachError) {
      setError(attachError);
    } finally {
      await closeDocumentBatch(childId).catch(() => undefined);
      setPending(false);
    }
  }

  const errorText = needsChild ? t.errorUploadTalk : error ? messageFor(error, t, "errorUploadTalk") : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2.5">
        <Button type="button" variant="outline" className="min-w-0 flex-1" disabled={pending} onClick={() => fileInputRef.current?.click()}>
          <Upload aria-hidden />
          {pending ? t.uploading : t.chooseFile}
        </Button>
        <Button type="button" variant="outline" className="min-w-0 flex-1" disabled={pending} onClick={() => cameraInputRef.current?.click()}>
          <Camera aria-hidden />
          {t.takePhoto}
        </Button>
      </div>

      <input ref={fileInputRef} type="file" accept="application/pdf,image/*" multiple className="hidden" tabIndex={-1} aria-hidden onChange={(event) => void handleChange(event)} />
      <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" className="hidden" tabIndex={-1} aria-hidden onChange={(event) => void handleChange(event)} />

      {errorText && (
        <p role="alert" className="rounded-2xl border border-warning-border bg-warning px-3 py-2 text-sm leading-5">
          {errorText}
        </p>
      )}

      {files.length > 0 && (
        <ul className="flex flex-col gap-2">
          {files.map((name, index) => (
            <li key={`${name}-${index}`} className="flex items-center gap-2 rounded-xl bg-secondary px-3 py-2 text-sm">
              <FileText className="size-4 shrink-0 text-primary" aria-hidden />
              <span className="min-w-0 flex-1 truncate">
                {name}
                <span className="block text-xs text-muted-foreground">{t.uploaded}</span>
              </span>
              <button
                type="button"
                aria-label={t.removeFile(name)}
                className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-card"
                onClick={() => setFiles((prev) => prev.filter((_, item) => item !== index))}
              >
                <X className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
