import { Global, Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { PassportModule } from "@nestjs/passport";
import { PrivacyModule } from "../privacy/privacy.module";
import { AuthMailService } from "./auth-mail.service";
import { AuthController } from "./auth.controller";
import { AuthGuard } from "./auth.guard";
import { AuthService } from "./auth.service";
import { JwtStrategy } from "./jwt.strategy";
import { APP_CONFIG } from "../config/config";
import { createGoogleClient, GOOGLE_CLIENT } from "./google.client";
import { GoogleController } from "./google.controller";
import { RateLimitService } from "./rate-limit.service";
import { TotpService } from "./totp.service";

@Global()
@Module({
  imports: [PassportModule, PrivacyModule],
  controllers: [AuthController, GoogleController],
  providers: [
    AuthService,
    TotpService,
    AuthMailService,
    RateLimitService,
    JwtStrategy,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: GOOGLE_CLIENT, useFactory: createGoogleClient, inject: [APP_CONFIG] },
  ],
})
export class AuthModule {}
