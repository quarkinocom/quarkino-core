import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { trackedFiles as tracked } from "../../helpers/tracked-files.js";

/**
 * Every tracked text file is text (#1099, widened in M71 T71.1).
 *
 * 🔴 `options.ts` wrote a NUL separator as the byte itself. Node reads it and
 * so does every registry here, but `grep` treats the file as binary and
 * matches nothing in it — so the CLI sweep that looked for exactly the defect
 * in that file reported clean, twice. The blindness was partial, which is
 * worse than total: the tools a person reaches for disagreed with the suite
 * and nothing reconciled them.
 *
 * 🔴 The rule then read `src/` only, because it lived beside a registry that
 * reads `src/`. The seed's `field-claims.ts` carried the same NUL, and a
 * `grep` for the seed's exported functions listed none in it while T71.1 was
 * inventorying exactly those. So the population is every file git tracks, and
 * the reach is asserted below rather than assumed.
 *
 * Tab, newline and carriage return are the three control characters a text
 * file may hold. Comments are not exempt: `grep` stops reading at the byte,
 * wherever it sits.
 */

const REPO = join(import.meta.dirname, "../../..");

/** Formats that are binary by design; everything else git tracks must decode as text. */
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|pdf|zip|gz|xlsx|docx|woff2?|ttf|otf|mp4)$/i;

/**
 * Text files that are deliberately not UTF-8, with the encoding they are read
 * in and the reason. They are still scanned, in that encoding.
 */
const DECLARED_ENCODINGS: Readonly<Record<string, { encoding: string; reason: string }>> = {
  "test/fixtures/imports/latin1.csv": {
    encoding: "latin1",
    reason: "the import's encoding detection is tested against a file that is not UTF-8",
  },
};

describe("tracked text files (#1099)", () => {
  it("no tracked text file carries a control byte that makes grep treat it as binary", () => {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const offenders: string[] = [];
    const undecodable: string[] = [];
    let scanned = 0;
    for (const path of tracked([], REPO)) {
      if (BINARY.test(path)) continue;
      const bytes = readFileSync(join(REPO, path));
      const declared = DECLARED_ENCODINGS[path];
      let text: string;
      try {
        text = declared ? new TextDecoder(declared.encoding).decode(bytes) : decoder.decode(bytes);
      } catch {
        undecodable.push(path);
        continue;
      }
      scanned += 1;
      // Scanned by code point rather than by regex: a character class over
      // control characters is what `no-control-regex` exists to refuse, and it
      // is right to — the class is unreadable and a range typo is invisible.
      const found = new Set<number>();
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) found.add(code);
      }
      if (found.size > 0) {
        const kinds = [...found].map((code) => `0x${code.toString(16)}`).join(", ");
        offenders.push(`${path} — ${kinds}`);
      }
    }

    expect(
      offenders,
      "a tracked file holds a raw control character, so `file` calls it data and `grep` skips " +
        "it silently. Write it as an escape (#1099):\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
    expect(
      undecodable,
      "a tracked file is neither UTF-8 text nor a known binary format; add its extension to " +
        "BINARY if it is binary by design",
    ).toEqual([]);
    // The reach. Each of these trees has held, or could hold, the byte; a walk
    // that stopped reaching one would pass over it in silence.
    expect(scanned).toBeGreaterThan(5000);
  });

  it("reaches every tree the suite, the install and the tooling read", () => {
    const files = tracked([], REPO);
    const trees = ["src/", "prisma/migrations/", "scripts/", "test/", "docs/"];
    expect(trees.filter((tree) => !files.some((path) => path.startsWith(tree)))).toEqual([]);
    // The recipes are JSON, not TypeScript: the kind of file a walk keyed on
    // one extension would pass over.
    expect(files).toContain("src/modules/content/recipes/corporate-site.recipe.json");
    // A declared exception names a file that is still there.
    expect(Object.keys(DECLARED_ENCODINGS).filter((path) => !files.includes(path))).toEqual([]);
  });
});
