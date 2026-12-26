import { Controller, Get, Query } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser } from "../auth/auth.decorators";
import type { AuthUser } from "../auth/auth.types";
import { parse } from "../common/zod";
import { RightsService } from "./rights.service";

const Q = z.object({ childId: z.string().uuid().optional(), all: z.enum(["1", "true"]).optional() });

@Controller("rights")
export class RightsController {
  constructor(private readonly rights: RightsService) {}

  @Get()
  get(@CurrentUser() u: AuthUser, @Query() query: unknown) {
    const q = parse(Q, query);
    return this.rights.forChild(u.id, q.childId, { all: Boolean(q.all) });
  }
}
