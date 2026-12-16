import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Nothing outside `src/lib/storage/` imports the S3 SDK (M60 T60.1 DoD).
 *
 * `media-storage.ts` opens with the claim that callers depend on the interface
 * "never on the S3 SDK directly, so a future provider swap (or an in-memory
 * fake for tests) needs no change above this line". Until this file, that was a
 * comment: nothing checked it, and the two members M60 adds are exactly the
 * kind that tempt a call site to reach past the interface — `createPresignedPost`
 * and `HeadObjectCommand` are one import away, and a route that used them
 * directly would work, would pass its own tests, and would silently make the
 * local driver a second-class path.
 *
 * Derived from the tree, not from a list of today's offenders: any new file
 * anywhere under `src/` is in the corpus the moment it exists.
 */

const SRC = join(__dirname, "../../src");
/** The one directory entitled to know the SDK exists. */
const ALLOWED = join("lib", "storage");

/**
 * Files outside that directory that may still speak S3, each with its reason.
 *
 * Exactly one, and it is not a media path at all. The rule this file enforces
 * is about `MediaStorage` — THIS instance's own object store, behind an
 * interface so that a deployment without a bucket still works. An export
 * destination is SOMEBODY ELSE'S bucket, configured from a row, with a
 * credential that arrived in a request; it has no `MediaStorage` to reach past
 * and routing it through one would mean the media store's own environment
 * config could reach an operator-supplied endpoint.
 *
 * Keyed by path so an exception cannot outlive the file it excuses — the
 * assertion below fails when a listed file is gone, which is what stops this
 * becoming a list nobody re-reads.
 */
const EXCEPTIONS: Readonly<Record<string, string>> = {
  [join("services", "export", "destinations", "s3.ts")]:
    "M57 T57.10 — delivery to a THIRD PARTY's bucket from a stored destination row. Not the " +
    "media store, has no MediaStorage to reach past, and deliberately builds its own client " +
    "with path-style addressing so the host connected to is the host that was validated.",
};

function tsFilesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      // `generated/` is Prisma's output — not ours to hold to this rule.
      if (entry !== "generated") out.push(...tsFilesUnder(path));
    } else if (entry.endsWith(".ts")) {
      out.push(path);
    }
  }
  return out;
}

/** Any `from "@aws-sdk/…"` — static import, type import or dynamic. */
const AWS_IMPORT = /from\s+["']@aws-sdk\/[^"']+["']|import\(\s*["']@aws-sdk\/[^"']+["']\s*\)/;

describe("the storage SDK stays behind the storage interface (M60 T60.1)", () => {
  const files = tsFilesUnder(SRC);

  it("the corpus is real — a guard that scanned nothing would pass silently", () => {
    // The failure this catches is the one the round-6 correctness lane names:
    // a guard that measured an empty corpus and reported success. If `src/`
    // ever stops being where the code is, this fails rather than the rule
    // quietly ceasing to apply.
    expect(files.length).toBeGreaterThan(500);
    expect(files.some((file) => file.endsWith(join("lib", "storage", "s3-storage.ts")))).toBe(true);
  });

  it("every declared exception still exists — the list cannot rot into excuses", () => {
    for (const path of Object.keys(EXCEPTIONS)) {
      expect(
        files.map((file) => relative(SRC, file)),
        `${path} is excused from the SDK boundary and no longer exists. Remove the exception.`,
      ).toContain(path);
    }
  });

  it("🔒 no file outside src/lib/storage imports from @aws-sdk/*", () => {
    const offenders = files
      .filter((file) => !relative(SRC, file).startsWith(ALLOWED + sep))
      .map((file) => relative(SRC, file))
      .filter((path) => !(path in EXCEPTIONS))
      .filter((path) => AWS_IMPORT.test(readFileSync(join(SRC, path), "utf8")));

    expect(
      offenders,
      "These files reach past `MediaStorage` to the S3 SDK. Every capability the " +
        "application needs from storage belongs on the interface, or the local driver " +
        "— the path a deployment without a bucket runs on — silently stops being able " +
        "to do it.",
    ).toEqual([]);
  });
});
