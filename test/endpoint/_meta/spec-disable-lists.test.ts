import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { layerGlobs } from "../../helpers/source-layers.js";

/**
 * Everything that reads an entry's per-entry disable lists reads them the same
 * way (#869, #885).
 *
 * `EntrySpec.disabledGroupIds` and `disabledKeyIds` turn parts of a shared spec
 * form off for one entry. **Three** surfaces consult them — the editor's write,
 * the public sheet and the compare matrix — and they agreed by coincidence
 * rather than by construction, which is the only reason it took a report to
 * notice that the write did not consult them at all.
 *
 * ## The two rules a copy gets wrong
 *
 * 1. **A disabled GROUP disables its keys.** A reader that checks only
 *    `disabledKeyIds` answers "enabled" for every key of a group somebody turned
 *    off. Two of the three did this correctly and the third was the write, which
 *    did neither.
 * 2. **The write's validation iterates the KEYS, not the submitted values.** So
 *    a required key an entry has explicitly disabled is still an error, and no
 *    order of requests escapes it — storing the disable changes nothing about
 *    the next attempt.
 *
 * ## What is pinned
 *
 * Any file under `src/services/` that names either column must reach
 * `specDisableFilter`. Not that it uses it correctly — that is what the endpoint
 * scenarios are for — but that a fourth reader cannot appear with its own
 * private interpretation, which is how the third one came to be wrong.
 *
 * Repositories are exempt by design: they WRITE the columns, and `entry-copy`
 * copies them verbatim, which is neither a read nor an interpretation.
 *
 * So is a service that only SUBMITS a list to the admin write
 * (`putEntrySpecForAdmin`), as a controller does: the write interprets it
 * through the filter. Content's recipe kinds do, since they became a service
 * (M76 D76.9). Bound, stated: a file that submits and also reads on its own
 * would pass here.
 */

const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const COLUMNS = /disabled(?:Group|Key)Ids/;
const FILTER = /\bspecDisableFilter\s*\(/;
/** Hands the lists to the one write, which reads them through the filter. */
const SUBMITS = /\bputEntrySpecForAdmin\s*\(/;
/** The write itself, which no submission excuses: #869 was this file. */
const DEFINES_THE_WRITE = /\bfunction\s+putEntrySpecForAdmin\b/;

/** The one file allowed to mention the columns without calling the helper. */
const OWNER = "src/services/spec/effective-keys.ts";

describe("one reading of the per-entry disable lists (#869 · #885)", () => {
  const files = execFileSync("git", ["ls-files", ...layerGlobs("services")], { encoding: "utf8" })
    .split("\n")
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));

  // 🔴 The population is "reaches the lists", not "names the columns". The
  // compare matrix hands a whole `EntrySpec` row to the helper and never spells
  // either column — a matcher keyed on the names alone would not see it, and
  // would then be counting two surfaces while claiming to cover three.
  const consumers = files.filter((f) => {
    const source = readFileSync(`${REPO}/${f}`, "utf8");
    return COLUMNS.test(source) || FILTER.test(source);
  });

  it("finds the consumers at all — the matcher itself must not rot", () => {
    // The write, the public sheet, the compare matrix, and the helper they share.
    expect(consumers).toContain(OWNER);
    expect(consumers.length).toBeGreaterThanOrEqual(4);
  });

  it("every service that reads the lists goes through the shared filter", () => {
    const rogue = consumers
      .filter((f) => f !== OWNER)
      .filter((f) => {
        const source = readFileSync(`${REPO}/${f}`, "utf8");
        if (FILTER.test(source)) return false;
        return DEFINES_THE_WRITE.test(source) || !SUBMITS.test(source);
      });
    expect(
      rogue,
      rogue.length === 0
        ? ""
        : "These read `disabledGroupIds`/`disabledKeyIds` with their own interpretation. Use " +
            "`specDisableFilter` from `services/spec/effective-keys.ts`: a disabled GROUP disables " +
            "its keys, and a reader that forgets answers 'enabled' for every key of a group " +
            `somebody turned off:\n  ${rogue.join("\n  ")}`,
    ).toEqual([]);
  });

  it("the helper is still the only place the sets are built", () => {
    // A second `new Set(spec.disabledKeyIds)` anywhere in services is a second
    // interpretation waiting to drift from this one.
    // Matched on a read from a stored row (`new Set(spec.disabledKeyIds)`), not
    // on the de-duplication of an incoming array — `[...new Set(body.ids)]` is a
    // write-side cleanup and has nothing to interpret.
    const building = files
      .filter((f) => f !== OWNER)
      .filter((f) =>
        /new Set\(\s*\w+[?.]*\.disabled(?:Group|Key)Ids/.test(readFileSync(`${REPO}/${f}`, "utf8")),
      );
    expect(
      building,
      building.length === 0
        ? ""
        : `These build their own membership sets from the columns:\n  ${building.join("\n  ")}`,
    ).toEqual([]);
  });
});
