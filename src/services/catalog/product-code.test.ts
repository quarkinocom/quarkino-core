import { describe, expect, it } from "vitest";
import { generateProductCode } from "./product-code.js";

/** M29 T29.16 — the pure half of the product-code generator. */
describe("generateProductCode", () => {
  it("wears the prefix, uppercased, with a hyphen and a fixed-length suffix", () => {
    const code = generateProductCode("acme");
    expect(code).toMatch(/^ACME-[0-9A-HJ-NP-Z]{6}$/);
  });

  it("is bare when there is no prefix", () => {
    expect(generateProductCode("")).toMatch(/^[0-9A-HJ-NP-Z]{6}$/);
    expect(generateProductCode("   ")).toMatch(/^[0-9A-HJ-NP-Z]{6}$/);
  });

  it("draws only from the unambiguous alphabet — no 0/O/1/I", () => {
    for (let i = 0; i < 200; i += 1) {
      expect(generateProductCode("X")).not.toMatch(/[01OI]/);
    }
  });

  it("is unlikely to repeat across draws", () => {
    const codes = new Set(Array.from({ length: 500 }, () => generateProductCode("A")));
    // 32^6 space — 500 draws colliding would be a real bug, not bad luck.
    expect(codes.size).toBeGreaterThan(495);
  });
});
