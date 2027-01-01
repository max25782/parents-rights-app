import { useSyncExternalStore } from "react";

import type { ChildIssue } from "@/i18n/errors";

const CHILD_KEY = "parents-rights-child";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readSelectedChildId(): string | undefined {
  try {
    const value = sessionStorage.getItem(CHILD_KEY);
    return value && UUID.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function writeSelectedChildId(id: string): void {
  try {
    sessionStorage.setItem(CHILD_KEY, id);
  } catch {
    // Приватный режим может запретить sessionStorage. Выбор остаётся в состоянии экрана.
  }
}

export function clearSelectedChildId(): void {
  try {
    sessionStorage.removeItem(CHILD_KEY);
  } catch {
    // то же ограничение хранилища
  }
}

export function isId(value: string | null | undefined): value is string {
  return Boolean(value && UUID.test(value));
}

export function readConversationId(childId: string): string | undefined {
  try {
    const value = sessionStorage.getItem(`parents-rights-conversation:${childId}`);
    return value && UUID.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const opening = new Map<string, Promise<string>>();

/** Один запрос на ребёнка, даже если экран смонтировался дважды. */
export function openConversation(childId: string, create: (childId: string) => Promise<string>): Promise<string> {
  const stored = readConversationId(childId);
  if (stored) return Promise.resolve(stored);
  const current = opening.get(childId);
  if (current) return current;
  const created = create(childId)
    .then((id) => {
      if (!readConversationId(childId)) writeConversationId(childId, id);
      return readConversationId(childId) ?? id;
    })
    .finally(() => opening.delete(childId));
  opening.set(childId, created);
  return created;
}

const CHAT_RESET_KEY = "parents-rights-chat-reset";

/** Сообщает открытому чату, что переписку стёрли и её нужно загрузить заново. */
export function markChatReset(): void {
  try {
    sessionStorage.setItem(CHAT_RESET_KEY, String(Date.now()));
  } catch {
    // без хранилища хватает события в этой вкладке
  }
  window.dispatchEvent(new Event("parents-rights-chat-reset"));
}

function subscribeChatReset(onChange: () => void): () => void {
  window.addEventListener("parents-rights-chat-reset", onChange);
  return () => window.removeEventListener("parents-rights-chat-reset", onChange);
}

/** Меняется после стирания: экраны с данными ребёнка перечитывают их. */
export function useChatReset(): string {
  return useSyncExternalStore(subscribeChatReset, readChatReset, () => "");
}

function readChatReset(): string {
  try {
    return sessionStorage.getItem(CHAT_RESET_KEY) ?? "";
  } catch {
    return "";
  }
}

export function clearConversationId(childId: string): void {
  try {
    sessionStorage.removeItem(`parents-rights-conversation:${childId}`);
  } catch {
    // то же ограничение хранилища
  }
}

export function writeConversationId(childId: string, conversationId: string): void {
  try {
    sessionStorage.setItem(`parents-rights-conversation:${childId}`, conversationId);
  } catch {
    // разговор всё равно создан, просто не переживёт обновление вкладки
  }
}

export function validateChild(nickname: string, birthDate: string): ChildIssue | null {
  const name = nickname.trim();
  if (name.length < 1 || name.length > 40) return "childName";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return "childDateFormat";
  const [year, month, day] = birthDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return "childDateInvalid";
  }
  if (date.getTime() > Date.now()) return "childDateFuture";
  const oldest = Date.now() - 30 * 365.25 * 86_400_000;
  if (date.getTime() <= oldest) return "childDateOld";
  return null;
}

export function isoDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}
