import { describe, expect, it } from "vitest";
import {
  SUGGESTION_VERDICTS,
  answerDigest,
  similarityOf,
} from "../../src/services/automation/suggestion-quality.service.js";

/**
 * The suggestion-quality mechanics (M61 T61.4) — the pure half. What the
 * verdicts DO to the ledger lives in `test/integration/suggestion-quality.test.ts`;
 * this file pins the two functions everything there leans on: the digest a
 * verdict must match, and the similarity figure that is stored INSTEAD of the
 * operator's text (AC 4, AC 6).
 */
describe("answerDigest", () => {
  it("is 16 hex characters, deterministic, and different per text", () => {
    const digest = answerDigest("A wool coat, lined.");
    expect(digest).toMatch(/^[0-9a-f]{16}$/);
    expect(answerDigest("A wool coat, lined.")).toBe(digest);
    expect(answerDigest("A lined wool coat.")).not.toBe(digest);
  });

  it("never contains the text it digests", () => {
    // The whole point of storing digests (AC 6): the answer itself is not
    // recoverable from the row.
    expect(answerDigest("SECRET-SUGGESTION")).not.toContain("SECRET");
  });
});

describe("similarityOf (AC 4)", () => {
  it("is 100 for an untouched answer, even one too long to measure", () => {
    expect(similarityOf("kept as-is", "kept as-is")).toBe(100);
    const long = "x".repeat(20_000);
    // Identity needs no matrix, so the length cap does not apply to it.
    expect(similarityOf(long, long)).toBe(100);
  });

  it("is 0 when either side is empty — nothing survived", () => {
    expect(similarityOf("something", "")).toBe(0);
    expect(similarityOf("", "something")).toBe(0);
  });

  it("scores a small edit high and a rewrite low", () => {
    // One substitution in ten characters: distance 1 over 10.
    expect(similarityOf("0123456789", "0123456780")).toBe(90);
    // "fully " inserted: distance 6 over the longer 25 characters.
    expect(similarityOf("A wool coat, lined.", "A wool coat, fully lined.")).toBe(76);
    // No character in common: nothing survived.
    expect(similarityOf("wool coat", "xyz")).toBe(0);
  });

  it("counts code points, not UTF-16 units", () => {
    // "café" NFC is four code points; dropping the accent is one edit in four.
    expect(similarityOf("café", "cafe")).toBe(75);
    // An astral pair is ONE character to the measure, not two.
    expect(similarityOf("\u{1F9F5}ab", "ab")).toBe(67);
  });

  it("is null past the measuring cap — unmeasured, never truncated", () => {
    expect(similarityOf("x".repeat(10_001), "y")).toBeNull();
    expect(similarityOf("y", "x".repeat(10_001))).toBeNull();
  });
});

describe("SUGGESTION_VERDICTS", () => {
  it("is the closed set the report counts by", () => {
    expect(SUGGESTION_VERDICTS).toEqual(["accepted", "edited", "discarded"]);
  });
});
