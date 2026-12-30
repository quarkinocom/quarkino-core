import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * 🔒 Every path that serves an asset's bytes goes through the ONE serving rule
 * (M60 T60.6 AC 6).
 *
 * ## Why this is derived and not a list
 *
 * Four places read an asset's bytes out of storage today. Before this milestone
 * each decided for itself what "may be served" meant, and each decided the same
 * thing — so nothing went wrong, and nobody noticed the answer was written four
 * times. A scan verdict is the first rule on which they would diverge, and the
 * person who adds a fifth reader, or a signed-URL redirect that skips the proxy
 * entirely, will not remember a verdict introduced in a milestone about direct
 * uploads.
 *
 * So the corpus is DERIVED from the source: any file that reaches for an
 * asset's stored bytes must also consult the rule. A list of today's four
 * routes would be a list that is correct on the day it is written and silently
 * incomplete afterwards — which is the shape #688 was, and the reason the
 * milestone asks for this one to be derived rather than enumerated.
 *
 * ## What counts as reaching for the bytes
 *
 * `getObject(<something>.storageKey)` or `getObject(<something>.key)` on media
 * storage. That is deliberately broad: a variant's `key` reaches an object just
 * as an asset's `storageKey` does, and a future reader that resolves a key some
 * third way will be caught by the `getMediaStorage()` half.
 *
 * ⚠️ **`readObjectBytes` counts too, and it had to be added rather than
 * foreseen.** T60.8 replaced `regeneration.service.ts`'s private reader with the
 * shared `readObjectBytes` helper, and this file's corpus — matching
 * `getObject(` — stopped seeing that file at all. The exemption survived the
 * refactor and the read did not, which is precisely the "a green must not mean
 * 'never looked'" failure the non-vacuity case below was written against; it
 * was the STALE-EXEMPTION case that actually caught it. Any future helper that
 * wraps a read belongs in this pattern on the day it is written.
 */

const SRC = join(import.meta.dirname, "../../src");

/** The functions that answer "may these bytes be served". */
const RULE = ["isPubliclyServable", "isServableToAuthorised"];

/**
 * The source with its import statements removed.
 *
 * Written after a sabotage that PASSED. Removing the rule's CALL from the
 * public media proxy — leaving its import untouched, which is exactly what an
 * editor's auto-import leaves behind — did not fail this test, because the name
 * still appeared in the file. The guard was matching a string, and an import is
 * a string.
 *
 * So the search runs over the body. A file that imports the rule and never
 * calls it is precisely the state this test exists to catch.
 */
function bodyOf(source: string): string {
  return source
    .split("\n")
    .filter((line) => !/^\s*import\b/.test(line) && !/^\s*\}?\s*from\s+"/.test(line))
    .join("\n");
}

/**
 * Files that reach an object without consulting the rule, with the reason.
 *
 * Every entry must say why the bytes are not an asset being SERVED — because
 * that is the only acceptable reason, and writing it down is what stops this
 * becoming the place a reader silences the test.
 */
const EXEMPT: Record<string, string> = {
  "services/storage/storage-migration.service.ts":
    "reads every stored object to copy it to another location and to hash both copies (#158 C). " +
    "The bytes go from one store to another and to a SHA-256, never to a caller, so there is no " +
    "audience for a serving verdict; a quarantined file moves like any other.",
  "services/media/regeneration.service.ts":
    "reads an asset's ORIGINAL in order to rebuild its renditions. The bytes never leave the " +
    "building — they go to `sharp` and back to storage — so there is no audience for a verdict " +
    "to protect. An infected original is not made safer by refusing to resize it, and refusing " +
    "would leave the library permanently half-rebuilt on any instance that ever had one.",
  "services/media/svg-reclean.service.ts":
    "reads a stored SVG to clean it and writes the result to the same place (`quarkino media " +
    "clean-svg`). The bytes go to the sanitizer and back to storage, never to a caller; a withheld " +
    "file is cleaned as well, and stays withheld.",
  "services/media/scan/scan.service.ts":
    "reads the object in order to ASK the question this rule answers. It is the one file that " +
    "must reach the bytes before a verdict exists — consulting the rule here would be a scanner " +
    "refusing to scan anything it had not already cleared. Nothing leaves the building: the " +
    "stream goes to the scanner's socket and the answer comes back as a status.",
  "services/media/upload-grant.service.ts":
    "reads the object it has just accepted, to hand to the acceptance path. This is the read " +
    "that PRODUCES the asset — the row does not exist yet, so there is no verdict to consult; " +
    "the verdict is what this path goes on to request.",
  "services/assist/assist.service.ts":
    "sends an image to a vision provider (M61 T61.8). Not a serve: it has its own, stricter gate " +
    "— the private refusal in that file is unconditional — and its audience is a provider rather " +
    "than a person. Worth revisiting if scanning is ever on by default; recorded here rather " +
    "than fixed, because widening the rule to cover outbound provider calls is a different " +
    "decision from the one T60.6 made.",
  "services/import/import.service.ts":
    "reads the uploaded spreadsheet an import job was created from. The bytes are parsed, never " +
    "returned, and the file is an operator's own upload being consumed by the job they started.",
  "services/privacy/data-export.service.ts":
    "reads a built EXPORT object, which is not an asset at all — M42 writes those under " +
    "`exports/` with no `Asset` row (D42.5). There is no asset and therefore no verdict.",
  "services/export/schedule.service.ts":
    "the same: a built export file being delivered to its destination, not an asset.",
  "controllers/export/export.controller.ts":
    "streams a built export's object by the transfer job's `objectKey`. Not an asset — M42's " +
    "export files deliberately have no `Asset` row (D42.5) — and the access check is the " +
    "operator's own permission over the job.",
  "controllers/form/form-submission.controller.ts":
    "the same shape: it runs an export of a form's submissions and streams the resulting file " +
    "by its transfer-job key. The uploaded files a submission ATTACHES are assets and are " +
    "served through `/media`, which does consult the rule.",
  "controllers/reports/report.controller.ts":
    "streams a built report export by its transfer-job key. Not an asset.",
  "services/invoice/render.service.ts":
    "reads the rendered PDF artefact it wrote itself, and the instance's own logo, in order to " +
    "compose a legal document. The artefact is not an asset; the logo is one the operator " +
    "configured for the instance, embedded rather than served, and refusing to render every " +
    "invoice because a logo had an unresolved verdict would stop the business rather than " +
    "protect anybody.",
};

function sourceFiles(directory: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "generated") continue;
      out.push(...sourceFiles(path));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(path);
    }
  }
  return out;
}

/** Files that fetch an object out of media storage, relative to `src/`. */
function objectReaders(): { path: string; source: string }[] {
  return (
    sourceFiles(SRC)
      .map((path) => ({ path, source: readFileSync(path, "utf8") }))
      .filter(({ source }) => /getObject\s*\(|readObjectBytes\s*\(/.test(source))
      .filter(({ path }) => !path.endsWith(join("lib", "storage", "media-storage.ts")))
      // The drivers implement `getObject`; they do not call it.
      .filter(({ path }) => !path.includes(join("lib", "storage")))
      .map(({ path, source }) => ({
        path: path.slice(SRC.length + 1).replaceAll("\\", "/"),
        source,
      }))
  );
}

describe("one serving rule (T60.6 AC 6)", () => {
  it("looks at bodies, not imports — the sabotage that first passed here", () => {
    // A file that imports the rule and never calls it must be an offender. The
    // first version of this test matched the whole source, so removing the call
    // and leaving the import behind — what an auto-import leaves — passed.
    const importedOnly =
      'import { isPubliclyServable } from "x";\nexport function f() {\n  return 1;\n}';
    expect(bodyOf(importedOnly).includes("isPubliclyServable(")).toBe(false);
    const called = importedOnly.replace("return 1;", "return isPubliclyServable(a);");
    expect(bodyOf(called).includes("isPubliclyServable(")).toBe(true);
  });

  it("finds the object readers at all — a green must not mean 'never looked'", () => {
    const readers = objectReaders();
    // Non-vacuity. If a refactor moved every read behind a helper this test
    // would pass by examining nothing, and the exemption list below would
    // quietly become the whole answer.
    expect(readers.length).toBeGreaterThanOrEqual(6);
    expect(readers.map((r) => r.path)).toContain("controllers/media/media.controller.ts");
  });

  it("lets no path serve an asset's bytes without consulting the rule", () => {
    const offenders = objectReaders()
      .filter(({ path }) => !(path in EXEMPT))
      // `fn(` and not `fn`: the rule must be CALLED. See `bodyOf`.
      .filter(({ source }) => !RULE.some((fn) => bodyOf(source).includes(`${fn}(`)))
      .map(({ path }) => path);

    expect(
      offenders,
      "These read an asset's bytes out of storage without asking whether the asset may be " +
        "served. Call `isPubliclyServable` (a public path) or `isServableToAuthorised` (a path " +
        "that has already checked who is asking) from " +
        "`src/services/media/scan/resolution.ts`, or add the file to EXEMPT in this test WITH " +
        "the reason the bytes are not an asset being served:",
    ).toEqual([]);
  });

  it("keeps the exemptions honest: every excused file still exists and still reads an object", () => {
    // An exemption for a file that has been deleted or refactored is an excuse
    // outliving its reason — and the next reader takes it as evidence that the
    // question was considered.
    const readers = new Set(objectReaders().map((r) => r.path));
    const stale = Object.keys(EXEMPT).filter((path) => !readers.has(path));
    expect(stale, "EXEMPT names files that no longer read an object").toEqual([]);
  });

  it("makes every exemption give a real reason", () => {
    for (const [path, reason] of Object.entries(EXEMPT)) {
      expect(
        reason.length,
        `${path}'s exemption needs a reason, not a placeholder`,
      ).toBeGreaterThan(60);
    }
  });
});
