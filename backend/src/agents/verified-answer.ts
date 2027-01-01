import type { ExpertOutput } from "./contracts";

type VerifiedClaim = NonNullable<ExpertOutput["claims"]>[number];
type ClaimSource = ExpertOutput["sources"][number];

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

/** Утверждение снимается, если проверяющий назвал его текст или цитату. */
export function dropRejectedClaims(claims: VerifiedClaim[], problems: { claim: string }[]): VerifiedClaim[] {
  if (!problems.length) return claims;
  return claims.filter((claim) => {
    const text = claim.text.trim().toLowerCase();
    const quote = claim.quoteHe.trim().toLowerCase();
    return !problems.some((problem) => {
      const named = problem.claim.trim().toLowerCase();
      return !!named && (named === text || named === quote || text.includes(named) || named.includes(text));
    });
  });
}

/** Один способ положить проверенные утверждения в ответ эксперта и в текст для родителя. */
export function withVerifiedClaims(out: ExpertOutput, claims: VerifiedClaim[]): ExpertOutput {
  const sources = sourcesForClaims(claims, out.sources);
  return { ...out, claims, sources, answerRu: renderVerifiedAnswer(claims, sources) };
}
