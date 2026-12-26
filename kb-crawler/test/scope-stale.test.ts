import { describe, expect, it } from "vitest";
import { withScope } from "../src/extract/extract";
import { staleBenefits } from "../src/review/stale";

describe("withScope", () => {
  it("добавляет префикс общины и не дублирует его", () => {
    expect(withScope("disabled-parking-zone-home", "karnei-shomron")).toBe("karnei-shomron-disabled-parking-zone-home");
    expect(withScope("karnei-shomron-parking", "karnei-shomron")).toBe("karnei-shomron-parking");
  });
  it("национальный источник slug не меняет", () => {
    expect(withScope("disabled-parking-zone-home")).toBe("disabled-parking-zone-home");
  });
});

describe("staleBenefits", () => {
  const mk = (data: unknown, approvedAt: Date) => ({
    slug: "x", nameHe: "x", jurisdiction: "national", versions: [{ data, approvedAt }],
  });
  const fakeDb = (items: unknown[]) => ({ benefit: { findMany: async () => items } }) as never;
  const now = new Date("2026-11-28T00:00:00Z");

  it("помечает давно не проверявшиеся и суммы за прошлый год", async () => {
    const db = fakeDb([
      mk({ checkedAt: "2026-11-20T00:00:00Z", amounts: [{ label: "a", asOf: "נכון לינואר 2026" }] }, now),
      mk({ checkedAt: "2026-08-01T00:00:00Z", amounts: [] }, now),
      mk({ checkedAt: "2026-11-25T00:00:00Z", amounts: [{ label: "b", asOf: "לשנת 2024" }] }, now),
    ]);
    const res = await staleBenefits(db, { now });
    expect(res).toHaveLength(2);
    expect(res[0].reasons[0]).toContain("не перепроверялись");
    expect(res[1].reasons[0]).toContain("2024");
  });
});
