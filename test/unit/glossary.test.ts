import { describe, expect, it } from "vitest";
import {
  compileGlossary,
  hintsFor,
  protectText,
  restoreText,
  termsIn,
  verifyText,
} from "../../src/services/content/glossary.service.js";

/**
 * The glossary's matching and protection mechanics (M61 T61.2).
 *
 * These are the pure decisions: which spans of a source string are terms
 * (AC 7, AC 8), what replaces them on the way out, and what must be true of
 * the text that comes back (AC 1-3). The job-level behaviour — a sister that
 * fails on a violation, the memory interaction — is integration territory.
 */
describe("glossary matching", () => {
  const glossary = compileGlossary([
    { term: "Quark", targets: { fa: "کوارک" } },
    { term: "Quarkino", targets: {} },
    { term: "C++ (v2)", targets: {} },
  ]);

  it("longest match wins, whatever order the rows arrived in (AC 7)", () => {
    const applied = termsIn("The Quarkino runs on Quark", glossary, "fa");
    expect([...applied.keys()].sort()).toEqual(["Quark", "Quarkino"]);
    // And the composite was NOT read as `Quark` + `ino`.
    expect(applied.get("Quarkino")).toBe("Quarkino");
    expect(applied.get("Quark")).toBe("کوارک");
  });

  it("matches at letter/digit boundaries only — `Quark` never fires inside `Quarks`", () => {
    expect(termsIn("Three Quarks for Muster Mark", glossary, "fa").size).toBe(0);
    // Punctuation and string edges are boundaries.
    expect(termsIn("Quark, obviously.", glossary, "fa").size).toBe(1);
    expect(termsIn("Quark", glossary, "fa").size).toBe(1);
  });

  it("treats a term as a literal, not a pattern (AC 8)", () => {
    const applied = termsIn("Built with C++ (v2) today", glossary, "fa");
    expect(applied.has("C++ (v2)")).toBe(true);
    // The metacharacters did not widen the match.
    expect(termsIn("Built with Cxx xv2x today", glossary, "fa").size).toBe(0);
  });

  it("survives RTL marks inside a term (AC 8)", () => {
    const rtl = compileGlossary([{ term: "نامک‏CMS", targets: {} }]);
    const text = "دربارهٔ نامک‏CMS بخوانید";
    const { text: protectedText, applied } = protectText(text, rtl, "en");
    expect(applied.size).toBe(1);
    const restored = restoreText(protectedText, rtl, "en", applied);
    expect(restored.violations).toEqual([]);
    expect(restored.text).toBe(text);
  });

  it("protects, then restores exactly — including a term the provider MOVED or DUPLICATED (AC 2)", () => {
    const { text: sent, applied } = protectText("A Quarkino coat", glossary, "de");
    expect(sent).not.toContain("Quarkino");
    expect(sent).toMatch(/⟦\d+⟧/u);

    // The "provider" reorders the sentence and repeats the protected term.
    const token = /⟦\d+⟧/u.exec(sent)![0];
    const cameBack = `${token} Mantel — ja, ${token}!`;
    const restored = restoreText(cameBack, glossary, "de", applied);
    expect(restored.violations).toEqual([]);
    expect(restored.text).toBe("Quarkino Mantel — ja, Quarkino!");
  });

  it("restores the FIXED target for a locale that has one, and the term itself elsewhere (AC 4)", () => {
    const fa = protectText("Pure Quark", glossary, "fa");
    expect(restoreText(fa.text, glossary, "fa", fa.applied).text).toBe("Pure کوارک");
    const de = protectText("Pure Quark", glossary, "de");
    expect(restoreText(de.text, glossary, "de", de.applied).text).toBe("Pure Quark");
  });

  it("reports a dropped token as a violation instead of restoring silence (AC 3)", () => {
    const { text: sent, applied } = protectText("A Quarkino coat", glossary, "fa");
    const withoutToken = sent.replace(/⟦\d+⟧/gu, "");
    const restored = restoreText(withoutToken, glossary, "fa", applied);
    expect(restored.violations).toEqual(["Quarkino"]);
  });

  it("reports token residue the provider invented (AC 3)", () => {
    const { text: sent, applied } = protectText("A Quarkino coat", glossary, "fa");
    const restored = restoreText(`${sent} ⟦99⟧`, glossary, "fa", applied);
    expect(restored.violations).toContain("(token residue)");
  });

  it("verifies a hint-taking vendor's output on the same rule (AC 1)", () => {
    const applied = termsIn("Pure Quark", glossary, "fa");
    // The vendor translated the brand instead of applying its own glossary.
    expect(verifyText("کوارکِ خالص", applied)).toEqual([]);
    expect(verifyText("چیز دیگری", applied)).toEqual(["Quark"]);
  });

  it("shapes hints as keep-or-target (AC 4)", () => {
    const applied = termsIn("Quarkino runs on Quark", glossary, "fa");
    expect(hintsFor(applied).sort((a, b) => a.term.localeCompare(b.term))).toEqual([
      { term: "Quark", target: "کوارک" },
      { term: "Quarkino" },
    ]);
  });

  it("does nothing at all for an empty glossary", () => {
    const empty = compileGlossary([]);
    expect(empty.pattern).toBeNull();
    const { text, applied } = protectText("A Quarkino coat", empty, "fa");
    expect(text).toBe("A Quarkino coat");
    expect(applied.size).toBe(0);
  });
});
