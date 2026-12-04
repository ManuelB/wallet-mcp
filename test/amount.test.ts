import { describe, expect, it } from "vitest";
import { formatAmount, parseAmount } from "../src/amount.js";

describe("parseAmount", () => {
  it("converts exactly into base units", () => {
    expect(parseAmount("12.5", 6)).toBe(12_500_000n);
    expect(parseAmount("12,50", 6)).toBe(12_500_000n);
    expect(parseAmount("0.000001", 6)).toBe(1n);
    expect(parseAmount("0.1", 6) + parseAmount("0.2", 6)).toBe(300_000n);
    expect(parseAmount("9007199254740993", 6)).toBe(9007199254740993_000000n);
  });
  it("rejects invalid amounts", () => {
    for (const bad of ["", "0", "0.0", "-1", "1e3", "1.2.3", "0.0000001", "abc", ".5", "1.", "1 000"]) {
      expect(() => parseAmount(bad, 6), bad).toThrow();
    }
  });
});

describe("formatAmount", () => {
  it("formats without trailing zeros", () => {
    expect(formatAmount(12_500_000n, 6)).toBe("12.5");
    expect(formatAmount(1n, 6)).toBe("0.000001");
    expect(formatAmount(100_000_000n, 6)).toBe("100");
    expect(formatAmount(0n, 6)).toBe("0");
  });
});
