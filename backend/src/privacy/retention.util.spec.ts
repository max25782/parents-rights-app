import { computeExpiry, DAY_MS, tagFor } from "./retention.util";

describe("computeExpiry", () => {
  const from = new Date("2026-11-01T10:00:00Z");

  it("по умолчанию через 30 дней", () => {
    const e = computeExpiry({ retentionMode: "DEFAULT_30D", keepUntil: null }, from)!;
    expect(e.getTime() - from.getTime()).toBe(30 * DAY_MS);
  });

  it("срок по умолчанию настраивается", () => {
    const e = computeExpiry({ retentionMode: "DEFAULT_30D", keepUntil: null }, from, 7)!;
    expect(e.getTime() - from.getTime()).toBe(7 * DAY_MS);
  });

  it("FOREVER = не удалять автоматически", () => {
    expect(computeExpiry({ retentionMode: "FOREVER", keepUntil: null }, from)).toBeNull();
  });

  it("UNTIL_DATE = выбранная дата", () => {
    const until = new Date("2027-03-01T00:00:00Z");
    expect(computeExpiry({ retentionMode: "UNTIL_DATE", keepUntil: until }, from)).toEqual(until);
  });

  it("тег S3: только режим по умолчанию отдаёт файл под lifecycle-удаление", () => {
    expect(tagFor({ retentionMode: "DEFAULT_30D", keepUntil: null })).toBe("30d");
    expect(tagFor({ retentionMode: "FOREVER", keepUntil: null })).toBe("keep");
    expect(tagFor({ retentionMode: "UNTIL_DATE", keepUntil: new Date() })).toBe("keep");
  });
});
