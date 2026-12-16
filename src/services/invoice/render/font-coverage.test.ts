import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FontCoverage } from "./font-coverage.js";
import { VENDORED_FONT_FILES } from "./typst.js";

/**
 * The cmap reader, against the real vendored files (T62.5). If the vendored
 * font ever stops claiming the Persian ranges — a bad pin, an impostor file,
 * a broken extract — every assertion here goes red before any invoice does.
 */
describe("FontCoverage over the vendored faces", () => {
  it("the vendored files exist (run `node scripts/vendor/renderer.mjs` if this fails)", () => {
    for (const file of VENDORED_FONT_FILES) expect(existsSync(file), file).toBe(true);
  });

  const coverage = new FontCoverage(VENDORED_FONT_FILES);

  it("covers the Persian letters and both digit sets an invoice uses", () => {
    // Farsi-specific letters, Arabic-Indic and Extended digits, the
    // Persian thousands/decimal separators.
    for (const ch of "فاکتورپچژگیهٔ۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩٬٫،؛") {
      expect(coverage.covers(ch.codePointAt(0)!), `U+${ch.codePointAt(0)!.toString(16)}`).toBe(
        true,
      );
    }
  });

  it("covers Latin and the euro through the embedded-face baseline", () => {
    for (const ch of "INVoice0123456789€-.") {
      expect(coverage.covers(ch.codePointAt(0)!)).toBe(true);
    }
  });

  it("does not claim scripts nothing vendored can draw", () => {
    expect(coverage.covers("山".codePointAt(0)!)).toBe(false);
    expect(coverage.covers("Ω".codePointAt(0)!)).toBe(false);
    expect(coverage.firstUncovered("مبلغ 漢")).toBe("漢");
    expect(coverage.firstUncovered("مبلغ ۱٬۲۹۰")).toBeNull();
  });

  it("exempts invisible characters — bidi marks and spaces need no glyph", () => {
    for (const cp of [0x200c, 0x200f, 0x202b, 0x202f, 0x061c]) {
      expect(coverage.covers(cp), `U+${cp.toString(16)}`).toBe(true);
    }
  });
});
