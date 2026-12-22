import { describe, expect, it } from "vitest";
import { formatArgentinaDateTime, formatPassportDate } from "@/routes/membresia.$token";

describe("Membership card Argentina timezone formatting", () => {
  it("converts UTC consumption timestamps to America/Argentina/Buenos_Aires", () => {
    // 23:22 UTC = 20:22 hs in Argentina (UTC-3)
    expect(formatArgentinaDateTime("2026-12-07T23:22:00.000Z")).toBe("07/12/2026 · 20:22 hs");
    // 01:15 UTC on Dec 8 = 22:15 hs on Dec 7 in Argentina
    expect(formatArgentinaDateTime("2026-12-08T01:15:00Z")).toBe("07/12/2026 · 22:15 hs");
    expect(formatPassportDate("2026-12-08T01:15:00Z")).toBe("07 DIC 26");
  });

  it("preserves date-only expiration strings without shifting day", () => {
    expect(formatPassportDate("2026-12-31")).toBe("31 DIC 26");
    expect(formatArgentinaDateTime("2026-12-31")).toBe("31/12/2026");
  });
});
