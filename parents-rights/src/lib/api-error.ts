export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as { code?: unknown; message?: unknown };
  if (typeof record.code === "string") return record.code;
  if (record.message && typeof record.message === "object") {
    const nested = (record.message as { code?: unknown }).code;
    if (typeof nested === "string") return nested;
  }
  return undefined;
}

export async function fail(res: Response): Promise<ApiError> {
  const text = await res.text();
  let code: string | undefined;
  let message = "";
  if (text) {
    try {
      const body = JSON.parse(text) as { message?: unknown };
      code = errorCode(body);
      if (typeof body.message === "string" && body.message.trim()) message = body.message;
    } catch {
      message = text;
    }
  }
  return new ApiError(res.status, message, code ?? (res.status === 401 ? "INVALID_TOKEN" : undefined));
}
