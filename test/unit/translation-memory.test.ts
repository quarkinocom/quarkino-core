import { describe, expect, it } from "vitest";
import {
  memoryContextFor,
  memorySourceHash,
  normaliseMemorySource,
} from "../../src/services/content/translation-memory.service.js";

/**
 * The translation memory's key discipline (M61 T61.1, D61.1).
 *
 * The key is what makes an exact-match memory safe: too coarse and one field's
 * choice bleeds into another, too eager a normalisation and it serves a
 * translation of a DIFFERENT string. These pin the parts that decide a hit.
 */
describe("the memory key", () => {
  it("discriminates by the ROOT field key — the field kind, not the position", () => {
    // A repeatable group's third caption and its first are the same KIND of
    // string; per-position contexts would kill the reuse the memory exists for.
    expect(memoryContextFor("piece", "items[3].caption")).toBe("piece:items");
    expect(memoryContextFor("piece", "body#2")).toBe("piece:body");
    expect(memoryContextFor("piece", "headline")).toBe("piece:headline");
    // And by content type: the same field key on another type is another kind.
    expect(memoryContextFor("landing", "headline")).toBe("landing:headline");
  });

  it("normalises to NFC + trim and NOTHING else", () => {
    // The same visible string in NFC and NFD forms is one string - written
    // as escapes, because two identical-looking literals could be the same
    // bytes and would then pin nothing.
    expect(normaliseMemorySource("caf\u00e9")).toBe(normaliseMemorySource("cafe\u0301"));
    expect(normaliseMemorySource("  A coat  ")).toBe("A coat");
    // Case is meaning ("IT" the country is not "it"), so it survives.
    expect(normaliseMemorySource("IT")).not.toBe(normaliseMemorySource("it"));
    // Internal spacing is meaning too — a collapsed rewrite is a different string.
    expect(normaliseMemorySource("a  b")).not.toBe(normaliseMemorySource("a b"));
  });

  it("hashes the normalised form, 32 hex characters", () => {
    expect(memorySourceHash("caf\u00e9  ")).toBe(memorySourceHash("cafe\u0301"));
    expect(memorySourceHash("A coat")).toMatch(/^[0-9a-f]{32}$/);
    expect(memorySourceHash("A coat")).not.toBe(memorySourceHash("a coat"));
  });
});
