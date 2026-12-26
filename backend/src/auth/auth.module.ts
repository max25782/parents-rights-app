import { Global, Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { PassportModule } from "@nestjs/passport";
import { PrivacyModule } from "../privacy/privacy.module";
import { AuthMailService } from "./auth-mail.service";
import { AuthController } from "./auth.controller";
import { AuthGuard } from "./auth.guard";
import { AuthService } from "./auth.service";
import { JwtStrategy } from "./jwt.strategy";
import { RateLimitService } from "./rate-limit.service";
import { TotpService } from "./totp.service";

@Global()
@Module({
  imports: [PassportModule, PrivacyModule],
  controllers: [AuthController],
  providers: [AuthService, TotpService, AuthMailService, RateLimitService, JwtStrategy, { provide: APP_GUARD, useClass: AuthGuard }],
})
export class AuthModule {}
