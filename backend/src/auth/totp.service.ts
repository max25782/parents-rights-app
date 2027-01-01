import { BadRequestException, ConflictException, Inject, Injectable } from "@nestjs/common";
import { verify } from "argon2";
import { randomBytes } from "node:crypto";
import * as OTPAuth from "otpauth";
import { toDataURL } from "qrcode";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { AuditService } from "../privacy/audit.service";
import { RdsPrismaService } from "../rds/rds-prisma.service";
import { decrypt, encrypt, sha256 } from "./crypto";

const PERIOD = 30;
const RECOVERY_CODES = 10;
/** без пароля (вход через Google) 2FA подключают только сразу после входа */
const FRESH_SESSION_MS = 10 * 60 * 1000;

@Injectable()
export class TotpService {
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly db: RdsPrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Новый секрет. 2FA включится только после enable с кодом из приложения. */
  async setup(userId: string, sessionId: string, password: string | undefined) {
    const user = await this.db.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.totpEnabledAt) throw new ConflictException({ code: "TOTP_ALREADY_ENABLED" });
    await this.confirmOwner(user.passwordHash, sessionId, password);
    const secret = new OTPAuth.Secret({ size: 20 }).base32;
    await this.db.user.update({ where: { id: userId }, data: { totpSecret: encrypt(secret, this.cfg.AUTH_ENCRYPTION_KEY) } });
    const otpauthUrl = this.totp(secret, user.email).toString();
    return { secret, otpauthUrl, qr: await toDataURL(otpauthUrl) };
  }

  async enable(userId: string, sessionId: string, code: string): Promise<{ recoveryCodes: string[] }> {
    const user = await this.db.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.totpEnabledAt) throw new ConflictException({ code: "TOTP_ALREADY_ENABLED" });
    if (!user.totpSecret || !(await this.acceptCode(userId, user.totpSecret, code))) throw new BadRequestException({ code: "INVALID_CODE" });

    const recoveryCodes = Array.from({ length: RECOVERY_CODES }, () => randomBytes(8).toString("hex").replace(/(.{4})(?=.)/g, "$1-"));
    await this.db.$transaction([
      this.db.user.update({ where: { id: userId }, data: { totpEnabledAt: new Date() } }),
      this.db.recoveryCode.deleteMany({ where: { userId } }),
      this.db.recoveryCode.createMany({ data: recoveryCodes.map((c) => ({ userId, codeHash: sha256(normalizeRecovery(c)) })) }),
      this.db.session.update({ where: { id: sessionId }, data: { mfaAt: new Date() } }),
    ]);
    await this.audit.log(userId, "account.totp-enabled", "User", userId);
    return { recoveryCodes };
  }

  /** Второй фактор для текущей сессии: код из приложения или резервный. */
  async stepUp(userId: string, sessionId: string, code: string): Promise<void> {
    const user = await this.db.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.totpEnabledAt || !user.totpSecret) throw new BadRequestException({ code: "TOTP_NOT_ENABLED" });
    const ok = /^\d{6}$/.test(code) ? await this.acceptCode(userId, user.totpSecret, code) : await this.useRecoveryCode(userId, code);
    if (!ok) throw new BadRequestException({ code: "INVALID_CODE" });
    await this.db.session.update({ where: { id: sessionId }, data: { mfaAt: new Date() } });
  }

  /** Чтобы чужой с открытой сессией не привязал свой телефон. 400, а не 401: выходить клиенту не нужно. */
  private async confirmOwner(passwordHash: string | null, sessionId: string, password: string | undefined): Promise<void> {
    if (passwordHash) {
      if (!password || !(await verify(passwordHash, password))) throw new BadRequestException({ code: "INVALID_CREDENTIALS" });
      return;
    }
    const session = await this.db.session.findUniqueOrThrow({ where: { id: sessionId } });
    if (Date.now() - session.createdAt.getTime() > FRESH_SESSION_MS) throw new BadRequestException({ code: "REAUTH_REQUIRED" });
  }

  private totp(secret: string, email: string) {
    return new OTPAuth.TOTP({ issuer: "Parents Rights", label: email, secret: OTPAuth.Secret.fromBase32(secret), period: PERIOD });
  }

  private async acceptCode(userId: string, sealed: string, code: string): Promise<boolean> {
    const delta = this.totp(decrypt(sealed, this.cfg.AUTH_ENCRYPTION_KEY), "").validate({ token: code, window: 1 });
    if (delta === null) return false;
    const step = Math.floor(Date.now() / 1000 / PERIOD) + delta;
    const claimed = await this.db.user.updateMany({
      where: { id: userId, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] },
      data: { totpLastStep: step },
    });
    return claimed.count === 1;
  }

  private async useRecoveryCode(userId: string, code: string): Promise<boolean> {
    const used = await this.db.recoveryCode.updateMany({
      where: { userId, codeHash: sha256(normalizeRecovery(code)), usedAt: null },
      data: { usedAt: new Date() },
    });
    return used.count === 1;
  }
}

function normalizeRecovery(code: string): string {
  return code.toLowerCase().replace(/[^0-9a-f]/g, "");
}
