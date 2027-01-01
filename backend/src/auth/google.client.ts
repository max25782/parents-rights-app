import { createHash } from "node:crypto";
import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";
import type { AppConfig } from "../config/config";

export const GOOGLE_CLIENT = Symbol("GOOGLE_CLIENT");

export interface GoogleProfile {
  sub: string;
  email: string;
  emailVerified: boolean;
  /** домен Google Workspace, если учётная запись корпоративная */
  hostedDomain?: string;
}

export interface GoogleClient {
  authUrl(state: string, codeVerifier: string): string;
  exchange(code: string, codeVerifier: string): Promise<GoogleProfile>;
}

/** null, если ключи Google не заданы: вход через Google тогда выключен. */
export function createGoogleClient(cfg: AppConfig): GoogleClient | null {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret, GOOGLE_REDIRECT_URI: redirectUri } = cfg;
  if (!clientId || !clientSecret) return null;
  const client = () => new OAuth2Client({ clientId, clientSecret, redirectUri });

  return {
    authUrl: (state, codeVerifier) =>
      client().generateAuthUrl({
        scope: ["openid", "email"],
        state,
        prompt: "select_account",
        code_challenge: createHash("sha256").update(codeVerifier).digest("base64url"),
        code_challenge_method: CodeChallengeMethod.S256,
      }),
    async exchange(code, codeVerifier) {
      const oauth = client();
      const { tokens } = await oauth.getToken({ code, codeVerifier });
      if (!tokens.id_token) throw new Error("Google не вернул id_token");
      const payload = (await oauth.verifyIdToken({ idToken: tokens.id_token, audience: clientId })).getPayload();
      if (!payload?.sub || !payload.email) throw new Error("в id_token нет sub или email");
      return { sub: payload.sub, email: payload.email.toLowerCase(), emailVerified: payload.email_verified === true, hostedDomain: payload.hd };
    },
  };
}
