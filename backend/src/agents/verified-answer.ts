import type { ExpertOutput } from "./contracts";

export type VerifiedClaim = NonNullable<ExpertOutput["claims"]>[number] & { id: string };
type ClaimSource = ExpertOutput["sources"][number];

/** Нумерует утверждения, чтобы проверяющий снимал их по id, а не по подстроке. */
export function numberClaims(claims: NonNullable<ExpertOutput["claims"]>): VerifiedClaim[] {
  return claims.map((claim, index) => ({ ...claim, id: claim.id && claim.id.trim() ? claim.id : `c${index + 1}` }));
}

function sourceUrl(sources: ClaimSource[], slug: string): string {
  return sources.find((source) => source.slug === slug)?.url ?? "";
}

/** Текст для родителя собирается только из проверенных утверждений, цитат и ссылок. Черновик модели сюда не попадает. */
export function renderVerifiedAnswer(claims: VerifiedClaim[], sources: ClaimSource[]): string {
  return claims
    .map((claim) => [claim.text.trim(), claim.quoteHe.trim(), sourceUrl(sources, claim.slug)].filter(Boolean).join("\n"))
    .filter(Boolean)
    .join("\n\n");
}

export function sourcesForClaims(claims: VerifiedClaim[], sources: ClaimSource[]): ClaimSource[] {
  return claims.map((claim) => ({ slug: claim.slug, url: sourceUrl(sources, claim.slug), quote: claim.quoteHe }));
}

/** Утверждение снимается только если проверяющий назвал его id. Подстрока текста больше не используется. */
export function dropRejectedClaims(claims: VerifiedClaim[], problems: { claimId?: string }[]): VerifiedClaim[] {
  if (!problems.length) return claims;
  const rejected = new Set(problems.map((problem) => problem.claimId?.trim()).filter((id): id is string => !!id));
  return claims.filter((claim) => !rejected.has(claim.id));
}

/** Один способ положить проверенные утверждения в ответ эксперта и в текст для родителя. */
export function withVerifiedClaims(out: ExpertOutput, claims: VerifiedClaim[]): ExpertOutput {
  const numbered = numberClaims(claims);
  const sources = sourcesForClaims(numbered, out.sources);
  return { ...out, claims: numbered, sources, answerRu: renderVerifiedAnswer(numbered, sources) };
}
