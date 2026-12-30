import { describe, expect, it } from "vitest";
import { functionBlocks } from "./function-blocks.js";
import { readSource, sourceFiles, withoutComments } from "./org-scope-predicates.js";

/**
 * Every write to object storage says what happens to it when the call that made
 * it does not finish (#923 AC4).
 *
 * ## The defect this comes from
 *
 * `processImage` wrote the original **before** attempting the first rendition,
 * and a genuine PNG truncated to a third of its bytes — what an interrupted
 * upload actually produces — fails inside that first encoder. So a plausible
 * client input answered `500`, and the bytes stayed in the bucket with **no
 * `Asset` row pointing at them**.
 *
 * The residue is not merely untidy, it is invisible and permanent. The orphan
 * report says so in its own `definition` field: it counts _"Asset rows that no
 * record references"_ and explicitly **not** storage objects that have no asset
 * row. Every retry of the same broken file added another copy that nothing in
 * the product could ever find.
 *
 * ## Why a registry rather than one repair
 *
 * The issue named one producer. A write followed by anything that can throw is
 * the same shape, and the window is not visible from the call site — it is the
 * distance to whatever creates the row. So every `put` in the tree carries a row
 * here saying which it is:
 *
 *  - `cleans-up` — the call removes what it wrote when it does not finish;
 *  - `row-first` — the row exists before the bytes, so a failure leaves a row to
 *    find the object by rather than an object nothing knows about;
 *  - `content-addressed-retry` — the key is a hash of the bytes, so a retry
 *    writes the SAME key and the residue is bounded by one object per distinct
 *    file rather than one per attempt. Bounded is not zero, and a row saying so
 *    is a decision; silence is not.
 *
 * ## Bound, stated before the rows are read as a result
 *
 * It finds `storage.put` / `putStream` written as such. A write reached through
 * a variable bound to the storage object under another name, or through a helper
 * that takes the storage as a parameter, is invisible here — which is why the
 * population floor below is an assertion and not a comment.
 */

const WRITE = /\b(?:storage|getMediaStorage\(\))\s*\.\s*(?:put|putStream)\s*\(/;

type Disposition = "cleans-up" | "row-first" | "content-addressed-retry";

/** `<file>::<function>` → what happens to the bytes when the call does not finish. */
const STORAGE_WRITES: Record<string, { disposition: Disposition; why: string }> = {
  "src/lib/storage/s3-storage.ts::put": {
    disposition: "row-first",
    why:
      "#178. The journaled wrapper every `storageForTarget` write passes: it records the key in " +
      "`storage_writes` before the bytes move, so a write that never gets its row is found by " +
      "the hourly reconciliation and removed once no row names it.",
  },
  "src/lib/storage/s3-storage.ts::putStream": {
    disposition: "row-first",
    why: "#178. The same journal entry as `put`, for a streamed write; see `put`.",
  },
  "src/services/media/media.service.ts::keepStored": {
    disposition: "row-first",
    why:
      "#178. An upload reusing an object another row stored journals the key first, then writes " +
      "the bytes only if the object is gone; an upload that then fails leaves a journaled key " +
      "the reconciliation settles.",
  },
  "src/services/media/svg-reclean.service.ts::recleanStoredSvgs": {
    disposition: "content-addressed-retry",
    why:
      "It writes the cleaned SVG over the object its row already names, so no object is ever left " +
      "without a row. Stopped between the bytes and the row, the row keeps the old size and " +
      "checksum, which only find duplicates.",
  },
  "src/services/storage/storage-admin.service.ts::testLocation": {
    disposition: "cleans-up",
    why:
      "#158. The connection test deletes the canary it wrote as its third step; when that step " +
      "is the one that fails, the answer says so, and one small object under `health/` is left.",
  },
  "src/services/health/storage-probe.ts::probeLocation": {
    disposition: "content-addressed-retry",
    why:
      "#158. The readiness canary is one fixed key, `health/canary.txt`, written only when a " +
      "look-up misses: every later probe finds it, so the residue is one small object per " +
      "location, ever.",
  },
  "src/services/media/image-pipeline.ts::processImage": {
    disposition: "cleans-up",
    why:
      "#923. The original is written LAST, after every rendition has decoded, and every rendition " +
      "key written by the call is removed if a later one throws. The common failure — an " +
      "undecodable image — now writes nothing at all rather than writing and then deleting.",
  },
  "src/services/media/image-pipeline.ts::renderVariant": {
    disposition: "cleans-up",
    why: "Its caller records each key it returns and discards them together; see `processImage`.",
  },
  "src/services/media/media.service.ts::persistAccepted": {
    disposition: "content-addressed-retry",
    why:
      "The SVG and VIDEO/RAW branches write, then create the row. A database failure in between " +
      "leaves the object — but the key is `sha256` of the bytes, so the retry the operator makes " +
      "lands on the same key. The residue is one object per distinct file, not one per attempt, " +
      "and that same property is what lets a second policy reuse an existing object (#739).",
  },
  "src/services/media/placeholder-assets.ts::writeFiles": {
    disposition: "content-addressed-retry",
    why:
      "#192. The keys are fixed, `media/seed-{name}…`, and the row is written after them. A write " +
      "that stops half way leaves at most one set of objects per placeholder, which the next " +
      "recipe that names it overwrites.",
  },
  "src/services/import/import.service.ts::createImport": {
    disposition: "cleans-up",
    why:
      "The other direction, and it says so in its own comment: the row is created first and is " +
      "DELETED when the write fails, because a job pointing at an object that was never written " +
      "can never run and would sit in the operator's list as permanently QUEUED.",
  },
  "src/services/invoice/render.service.ts::runDocumentRender": {
    disposition: "content-addressed-retry",
    why:
      "The key is `invoices/{documentId}/{locale}-{calendar}.pdf` — derived, not random — so a " +
      "render that fails before the row is updated is overwritten by the next attempt rather " +
      "than accumulating. At most one object per document, locale and calendar.",
  },
  "src/services/privacy/data-export.service.ts::runDataExport": {
    disposition: "content-addressed-retry",
    why:
      "`data-exports/{requestId}.json` is derived from the request, so a failure between the " +
      "write and the row update leaves one object that the next run of the same request " +
      "overwrites. The request row is claimed before any of this, so there is always a row.",
  },
  "src/services/export/run-file.ts::shouldCancel": {
    disposition: "row-first",
    why:
      "Attributed to this name by the textual splitter; the write is `runExportJob`'s. The " +
      "transfer job row exists before the stream is written and carries the key, and the " +
      "partial file lives on scratch disk — which the code says is the point, because an object " +
      "store is where a partial file would become addressable.",
  },
};

describe("every storage write says what happens when the call does not finish (#923)", () => {
  const sites: string[] = [];
  for (const file of sourceFiles()) {
    const source = withoutComments(readSource(file));
    if (!WRITE.test(source)) continue;
    for (const fn of functionBlocks(source)) {
      if (WRITE.test(fn.source)) sites.push(`${file}::${fn.name}`);
    }
  }
  const unique = [...new Set(sites)];

  it("every site that writes to storage carries a row", () => {
    const undeclared = unique.filter((site) => !(site in STORAGE_WRITES));
    expect(
      undeclared,
      "this function writes bytes to object storage. Say what happens to them when the call does " +
        "not finish — the bytes outlive the request, and an object with no row is invisible to " +
        "the orphan report by that report's own definition (#923).",
    ).toEqual([]);
  });

  it("no row names a site that no longer writes", () => {
    // The other direction, or the file becomes a record of what used to be true.
    const stale = Object.keys(STORAGE_WRITES).filter((site) => !unique.includes(site));
    expect(stale, "this row names a function that no longer writes to storage").toEqual([]);
  });

  it("every row says why", () => {
    const silent = Object.entries(STORAGE_WRITES)
      .filter(([, row]) => !row.why || row.why.length < 40)
      .map(([site]) => site);
    expect(silent, "a disposition with no reasoning is a label, not a decision").toEqual([]);
  });

  it("is looking at a population that exists", () => {
    // A floor, because the matcher is textual: a write reached through a
    // differently-named binding is invisible, and a regex that stopped matching
    // would empty both rules above without failing either.
    expect(unique.length).toBeGreaterThanOrEqual(5);
  });
});
