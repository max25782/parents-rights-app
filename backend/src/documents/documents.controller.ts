import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, StreamableFile, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { z } from "zod";
import { CurrentUser, Public, RequireStrongAuth } from "../auth/auth.decorators";
import type { AuthUser } from "../auth/auth.types";
import { parse } from "../common/zod";
import { DocumentFieldsService, MANUAL_KEYS } from "./document-fields.service";
import { ALLOWED_MIME, DocumentsService } from "./documents.service";
import { DocumentFollowupService } from "./document-followup.service";

const ManualBody = z.object({ fieldKey: z.enum(MANUAL_KEYS), value: z.string().trim().min(1).max(500) });
const ConfirmBody = z.object({
  fields: z.array(z.object({ id: z.string().uuid(), value: z.string().trim().min(1).max(500).optional() })).max(60).optional(),
  confirmAll: z.boolean().optional(),
});
const UploadBody = z.object({ mime: z.enum(ALLOWED_MIME), childId: z.string().uuid().optional() });
const BatchCloseBody = z.object({ childId: z.string().uuid() });

@Controller("documents")
export class DocumentsController {
  constructor(
    private readonly docs: DocumentsService,
    private readonly fields: DocumentFieldsService,
    private readonly followup: DocumentFollowupService,
  ) {}

  /** Всё, что меняет документы или раскрывает их содержимое, требует второго фактора (если включено). */
  @Post("upload-url")
  @RequireStrongAuth()
  uploadUrl(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.docs.createUpload(user.id, parse(UploadBody, body));
  }

  /** Клиент закончил цикл выбора и загрузки файлов: пачка закрывается, можно слать одно автосообщение. */
  @Post("batch-close")
  @HttpCode(200)
  @RequireStrongAuth()
  async batchClose(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const input = parse(BatchCloseBody, body);
    await this.docs.assertChild(user.id, input.childId);
    await this.followup.closeBatch(input.childId);
    return { ok: true };
  }

  /** Сам файл. Браузер шлёт его сюда, когда хранилище — диск сервера, а не бакет. */
  @Post(":id/content")
  @HttpCode(200)
  @RequireStrongAuth()
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: 16 * 1024 * 1024 } }))
  saveContent(@CurrentUser() user: AuthUser, @Param("id", ParseUUIDPipe) id: string, @UploadedFile() file: unknown) {
    const body = fileBody(file);
    if (!body) throw new BadRequestException({ code: "EMPTY_FILE" });
    return this.docs.saveContent(user.id, id, body);
  }

  /** Короткая ссылка на файл с диска. Токен одноразовый, как подписанная ссылка бакета. */
  @Public()
  @Get("local/:token")
  async localFile(@Param("token") token: string): Promise<StreamableFile> {
    const opened = await this.docs.openLocal(token);
    if (!opened) throw new NotFoundException();
    return new StreamableFile(opened.bytes, { type: opened.mime, disposition: "inline" });
  }

  @Post(":id/confirm")
  @HttpCode(200)
  @RequireStrongAuth()
  confirm(@CurrentUser() user: AuthUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.docs.confirm(user.id, id);
  }

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.docs.list(user.id);
  }

  @Get(":id/download-url")
  @RequireStrongAuth()
  downloadUrl(@CurrentUser() user: AuthUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.docs.downloadUrl(user.id, id);
  }

  /** Что прочитано из документа и что уже подтвердил родитель. */
  @Get(":id/fields")
  @RequireStrongAuth()
  listFields(@CurrentUser() user: AuthUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.fields.list(user.id, id);
  }

  /** Родитель вводит данные сам, если документ не прочитался. */
  @Post(":id/fields")
  @RequireStrongAuth()
  addField(@CurrentUser() user: AuthUser, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.fields.addManual(user.id, id, parse(ManualBody, body));
  }

  /** Подтвердить или исправить прочитанное. До подтверждения поле в профиль семьи не попадает. */
  @Post(":id/fields/confirm")
  @HttpCode(200)
  @RequireStrongAuth()
  confirmFields(@CurrentUser() user: AuthUser, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.fields.confirm(user.id, id, parse(ConfirmBody, body));
  }

  @Delete(":id")
  @HttpCode(204)
  @RequireStrongAuth()
  async remove(@CurrentUser() user: AuthUser, @Param("id", ParseUUIDPipe) id: string) {
    await this.docs.remove(user.id, id);
  }
}

function fileBody(file: unknown): Buffer | undefined {
  if (!file || typeof file !== "object") return undefined;
  const body = (file as { buffer?: unknown }).buffer;
  return Buffer.isBuffer(body) && body.length > 0 ? body : undefined;
}
