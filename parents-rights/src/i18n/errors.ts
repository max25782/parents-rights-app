import { ApiError } from "@/lib/chat-api";
import type { Messages } from "@/i18n/messages";

export type ChildIssue = "childName" | "childDateFormat" | "childDateInvalid" | "childDateFuture" | "childDateOld";
export type FormIssueKey = ChildIssue | "errorLink";

export class FormIssue {
  readonly issue: FormIssueKey;

  constructor(issue: FormIssueKey) {
    this.issue = issue;
  }
}

type TextKey = { [K in keyof Messages]: Messages[K] extends string ? K : never }[keyof Messages];

const BY_CODE: Record<string, TextKey> = {
  VALIDATION: "errorValidation",
  CHILD_REQUIRED: "errorChildRequired",
  MFA_REQUIRED: "errorMfa",
  MIME_MISMATCH: "errorMime",
  EMPTY_FILE: "errorEmptyFile",
  NOT_UPLOADED: "errorNotUploaded",
  FILE_TOO_LARGE: "errorFileSize",
  DAILY_LIMIT: "errorDailyLimit",
  STORAGE_REJECTED: "errorStorage",
  TOO_MANY_CHILDREN: "errorTooManyChildren",
  NO_TOKEN: "errorUnauthorized",
  INVALID_TOKEN: "errorUnauthorized",
  FAILED: "errorReply",
  INVALID_CREDENTIALS: "errorCredentials",
  EMAIL_NOT_VERIFIED: "errorNotVerified",
  TOO_MANY_ATTEMPTS: "errorTooMany",
  INVALID_CODE: "errorCode",
  INVALID_LINK: "errorLink",
  MAIL_FAILED: "errorMail",
  GOOGLE_FAILED: "errorGoogle",
  GOOGLE_UNAVAILABLE: "errorGoogleOff",
  GOOGLE_EMAIL_UNVERIFIED: "errorGoogle",
  ACCOUNT_EXISTS: "errorAccountExists",
  REAUTH_REQUIRED: "errorReauth",
};

export function messageFor(error: unknown, t: Messages, fallback: TextKey): string {
  if (error instanceof FormIssue) return t[error.issue];
  if (error instanceof ApiError) {
    const key = error.code ? BY_CODE[error.code] : undefined;
    if (key) return t[key];
    if (error.status === 413) return t.errorFileSize;
    if (error.status === 404) return t.errorNotFound;
    if (error.status === 401) return t.errorUnauthorized;
    if (error.status === 429) return t.errorDailyLimit;
  }
  if (error instanceof Error && /failed to fetch|networkerror|load failed/i.test(error.message)) return t.errorNetwork;
  return t[fallback];
}
