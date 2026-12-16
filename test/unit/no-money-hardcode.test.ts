import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * M29 T29.20 — the no-hardcode guard (mirrors M27's throw-guard). The whole
 * milestone turned the tax divisor and rate constants into DATA; this test fails
 * the build if one is reintroduced into `src/`, naming file:line. It scans CODE
 * only — the same tokens are fine inside a comment that documents the history.
 *
 * Scope: the de-hardcode TARGETS — `VAT_DIVISOR`, `VAT_RATE_PERCENT`, and the
 * literal `1.22` (the old Italian VAT divisor) used in arithmetic. Currency
 * fallbacks (`?? "EUR"`) are an accepted, reviewed default (deviation (i)) and
 * are deliberately NOT banned here.
 */

const BANNED: { pattern: RegExp; label: string }[] = [
  { pattern: /\bVAT_DIVISOR\b/, label: "VAT_DIVISOR constant" },
  { pattern: /\bVAT_RATE_PERCENT\b/, label: "VAT_RATE_PERCENT constant" },
  { pattern: /(?<![\d.])1\.22(?![\d])/, label: "hardcoded 1.22 VAT divisor" },
];

export interface HardcodeHit {
  line: number;
  label: string;
  text: string;
}

/** Strip comments (line + block + JSDoc) and scan the remaining code for a
 * banned money literal. Returns one hit per (line, pattern). */
export function findMoneyHardcodes(source: string): HardcodeHit[] {
  const hits: HardcodeHit[] = [];
  let inBlock = false;
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    let code = lines[i]!;

    // Drop content inside a block comment (possibly spanning lines).
    if (inBlock) {
      const end = code.indexOf("*/");
      if (end === -1) continue;
      code = code.slice(end + 2);
      inBlock = false;
    }
    // Remove inline block comments; open one if it doesn't close on this line.
    for (;;) {
      const open = code.indexOf("/*");
      if (open === -1) break;
      const close = code.indexOf("*/", open + 2);
      if (close === -1) {
        code = code.slice(0, open);
        inBlock = true;
        break;
      }
      code = code.slice(0, open) + " " + code.slice(close + 2);
    }
    // Remove a line comment.
    const slash = code.indexOf("//");
    if (slash !== -1) code = code.slice(0, slash);

    for (const { pattern, label } of BANNED) {
      if (pattern.test(code)) hits.push({ line: i + 1, label, text: lines[i]!.trim() });
    }
  }
  return hits;
}

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "generated") continue; // Prisma client — not our code
      out.push(...tsFiles(full));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("no money/tax hardcode in src/ (T29.20)", () => {
  it("finds no banned money literal in any source file", () => {
    const offences: string[] = [];
    for (const file of tsFiles(join(process.cwd(), "src"))) {
      for (const hit of findMoneyHardcodes(readFileSync(file, "utf8"))) {
        offences.push(
          `${file.replace(process.cwd() + "/", "")}:${hit.line} — ${hit.label}: ${hit.text}`,
        );
      }
    }
    expect(offences).toEqual([]);
  });

  it("flags a reintroduced 1.22 divisor (proves the guard bites — AC2)", () => {
    const bad = "const net = grossCents / 1.22; // sneaky\nconst ok = 1;";
    const hits = findMoneyHardcodes(bad);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ line: 1, label: "hardcoded 1.22 VAT divisor" });
  });

  it("does NOT flag the same token inside a comment (history is allowed)", () => {
    const doc = "/**\n * This used to divide by 1.22. Now it is data.\n */\nconst x = 1;";
    expect(findMoneyHardcodes(doc)).toEqual([]);
  });

  it("flags the VAT constants by name", () => {
    expect(findMoneyHardcodes("const VAT_DIVISOR = 1.22;")).toHaveLength(2); // name + literal
    expect(findMoneyHardcodes("export const VAT_RATE_PERCENT = 22;")).toHaveLength(1);
  });
});
