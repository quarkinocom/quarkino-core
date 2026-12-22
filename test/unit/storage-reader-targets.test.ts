import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every path that touches an asset's OBJECT resolves the bucket from the ROW
 * (M60 T60.9 AC 5).
 *
 * ## The failure this exists for, in the task's own words
 *
 * T60.9's risk line says it plainly: *"every other task that touches storage
 * assumes one instance. AC 5 exists because this task lands after them and
 * silently invalidates that assumption."* Before this task there was one
 * bucket, so `getMediaStorage()` was not a choice — it was the only answer, and
 * eight files wrote it without thinking about it, correctly. Now it is a
 * choice, and it is the WRONG one everywhere an asset's own bytes are involved.
 *
 * The failure is quiet in both directions and that is what makes it worth a
 * guard rather than a review. A read from the wrong bucket 404s an image that
 * is perfectly fine. A DELETE against the wrong bucket does something worse: it
 * finds nothing, succeeds, and leaves the bytes behind for ever, while the row
 * that pointed at them is gone — so nothing will ever look again.
 *
 * ## Why the corpus is derived
 *
 * The same reason `setting-reader-overlay.test.ts` derives its own: a
 * hand-written list of the files that touch storage is a fact about the code
 * recorded where the code cannot contradict it. The ninth call site, added next
 * month by somebody who has never read this file, is the one the guard is for.
 *
 * ## What the exemptions are
 *
 * None any more, since #158. Generated files — an export bundle, an invoice
 * render, an import's input file, a report's output, a personal-data export —
 * used to be exempt because no policy named a target for them and they "lived
 * in the default bucket". That was the same bug as an asset's null target: the
 * default moves, and a file written before the move is not where the default
 * points afterwards. Every such row now records its location too, so the only
 * file left that names the default accessor is the storage layer defining it.
 *
 * Each is keyed by PATH and carries its reason, and the ratchet below fails an
 * exemption whose file no longer reaches for storage at all, so the register
 * empties itself rather than accumulating claims nobody rechecked.
 */
const SRC = join(process.cwd(), "src");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      // Generated Prisma code is not ours to hold to this rule.
      if (entry === "generated") continue;
      out.push(...sourceFiles(path));
      continue;
    }
    if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

/** The accessor that answers "the default bucket" and nothing else. */
const DEFAULT_ACCESSOR = "getMediaStorage(";
/** The accessor that answers "the bucket this row's bytes are in". */
const TARGET_ACCESSOR = "storageForTarget(";

/**
 * Files allowed to reach for the DEFAULT bucket, each with the reason.
 *
 * Every one of them handles an object this system generated, under a key of its
 * own, never accepted under an upload policy — so there is no target to resolve
 * and the default is the correct and only answer.
 */
const DEFAULT_IS_CORRECT: Readonly<Record<string, string>> = {
  "lib/storage/s3-storage.ts":
    "the accessor itself, defined here; since #158 nothing outside the storage layer calls it",
};

describe("an asset's object is read from the bucket its ROW names (T60.9 AC 5)", () => {
  const files = sourceFiles(SRC).map((path) => ({
    name: relative(SRC, path).split(sep).join("/"),
    text: readFileSync(path, "utf8"),
  }));

  it("🔴 no path reaches for the default bucket without a recorded reason", () => {
    const offenders = files
      .filter(({ name, text }) => text.includes(DEFAULT_ACCESSOR) && !DEFAULT_IS_CORRECT[name])
      .map(({ name }) => name);

    expect(
      offenders,
      "these reach for the DEFAULT storage bucket. If the object belongs to an Asset, resolve " +
        "the driver from the row instead — `storageForTarget(asset.storageTarget)` — because a " +
        "read from the wrong bucket 404s a good file and a DELETE against it succeeds having " +
        "deleted nothing. If the object is one this system generated and no policy accepted, " +
        "add it to DEFAULT_IS_CORRECT with that reason:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("every exemption names a file that still reaches for storage, and says why", () => {
    // The ratchet. A file that stopped touching storage, or was renamed, leaves
    // a claim behind that reads like a considered decision and is not one.
    const byName = new Map(files.map((file) => [file.name, file.text]));
    for (const [name, reason] of Object.entries(DEFAULT_IS_CORRECT)) {
      expect(byName.has(name), `${name} no longer exists — delete the exemption`).toBe(true);
      expect(
        byName.get(name)?.includes(DEFAULT_ACCESSOR),
        `${name} no longer reaches for the default bucket — delete the exemption`,
      ).toBe(true);
      expect(reason.length, `${name} must say WHY the default is correct for it`).toBeGreaterThan(
        30,
      );
    }
  });

  it("🔴 the asset paths actually resolve from the row — the rule is not vacuous", () => {
    // The other direction, and the one that catches a "fix" that satisfies the
    // rule above by deleting the storage call rather than by pointing it at the
    // right bucket. Each of these handles an Asset's own bytes and must say so.
    for (const name of [
      "services/media/media.service.ts",
      "services/media/scan/scan.service.ts",
      "services/media/regeneration.service.ts",
      "services/media/upload-grant.service.ts",
      "services/media/upload-grant-sweep.service.ts",
      "controllers/media/media.controller.ts",
      "controllers/content/album.controller.ts",
      "controllers/case/case-document.controller.ts",
      "controllers/case/admin-case.controller.ts",
      "services/assist/assist.service.ts",
      // The files this system generates record their location too, since #158:
      // an export, an invoice, an import's upload and a personal-data export
      // are read back, and purged, from where they were written.
      "services/invoice/render.service.ts",
      "services/import/import.service.ts",
      "services/import/retention.ts",
      "services/export/export.service.ts",
      "services/export/retention.ts",
      "services/export/schedule.service.ts",
      "services/privacy/data-export.service.ts",
      "services/reports/report-export.service.ts",
      "controllers/export/export.controller.ts",
      "controllers/reports/report.controller.ts",
      "controllers/form/form-submission.controller.ts",
    ]) {
      const text = files.find((file) => file.name === name)?.text;
      expect(text, `${name} is named here but does not exist`).toBeDefined();
      expect(
        text?.includes(TARGET_ACCESSOR),
        `${name} handles an asset's own bytes and must resolve its driver from the row`,
      ).toBe(true);
    }
  });

  it("the corpus is real — it would notice a file", () => {
    // Non-vacuity for the sweep itself. A recursive walk that returned nothing
    // would pass the first check for any implementation whatsoever.
    expect(files.length).toBeGreaterThan(400);
    expect(files.some((file) => file.text.includes(TARGET_ACCESSOR))).toBe(true);
    expect(files.some((file) => file.text.includes(DEFAULT_ACCESSOR))).toBe(true);
  });
});
