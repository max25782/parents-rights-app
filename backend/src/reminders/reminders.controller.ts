import { Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe } from "@nestjs/common";
import { CurrentUser } from "../auth/auth.decorators";
import type { AuthUser } from "../auth/auth.types";
import { RemindersService } from "./reminders.service";

@Controller("reminders")
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}
  @Get()
  upcoming(@CurrentUser() u: AuthUser) {
    return this.reminders.upcoming(u.id);
  }
  @Delete(":id")
  @HttpCode(204)
  async remove(@CurrentUser() u: AuthUser, @Param("id", ParseUUIDPipe) id: string) {
    await this.reminders.remove(u.id, id);
  }
}
