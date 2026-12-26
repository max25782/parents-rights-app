import { BadRequestException } from "@nestjs/common";
import type { z } from "zod";

/** Валидация тела запроса через zod: ошибка = 400 с понятным списком полей. */
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new BadRequestException({
      code: "VALIDATION",
      issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return r.data;
}
