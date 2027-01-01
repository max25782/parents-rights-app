/**
 * Какие загруженные документы бот ещё не объяснил в чате. Очередь переживает перезагрузку
 * (загрузить можно на главной, а чат открыть позже), и после ответа сервера документ из неё уходит навсегда.
 */
const QUEUE_KEY = "parents-rights-announce";

const uploadedNow = new Set<string>();
const requested = new Set<string>();
const finished = new Set<string>();

export function queueAnnounce(documentId: string): void {
  uploadedNow.add(documentId);
  write([...read().filter((id) => id !== documentId), documentId]);
}

export function isAwaitingAnnounce(documentId: string): boolean {
  return !finished.has(documentId) && (uploadedNow.has(documentId) || read().includes(documentId));
}

/** true ровно один раз за жизнь страницы и только для документа из очереди. */
export function claimAnnounce(documentId: string): boolean {
  if (requested.has(documentId) || !isAwaitingAnnounce(documentId)) return false;
  requested.add(documentId);
  return true;
}

export function completeAnnounce(documentId: string): void {
  finished.add(documentId);
  write(read().filter((id) => id !== documentId));
}

/** Сбой: в этой странице не повторяем, в очереди документ остаётся до следующей загрузки. */
export function postponeAnnounce(documentId: string): void {
  finished.add(documentId);
}

export function isUploadedNow(documentId: string): boolean {
  return uploadedNow.has(documentId);
}

function read(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function write(ids: string[]): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(ids.slice(-50)));
  } catch {
    // приватный режим: остаётся память страницы
  }
}
