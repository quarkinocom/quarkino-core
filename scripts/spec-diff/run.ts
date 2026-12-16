import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  compareSpecs,
  formatChanges,
  formatInherited,
  INFO_SAMPLE,
  splitInherited,
  verdict,
  type AcceptedBy,
  type SpecChange,
} from "./lib.js";
import { releaseSpec, sourceFromEnv } from "./release.js";

/**
 * `npm run spec:diff -- --base <ref>` (#21, M49 T49.7).
 *
 * Compares the committed OpenAPI document at `<ref>` against the one in the
 * working tree and fails when the branch breaks the contract.
 *
 * **This reads two files and exits.** It does not boot the app, does not touch
 * the database and does not run the suite (#21 AC4) — the spec is already a
 * committed artefact, which is what T49.6 was for. On a branch that changes no
 * route the whole step is two `JSON.parse`s. There is a test asserting this file
 * imports nothing from `src/`, because "it is fast" is a property that decays
 * the first time somebody needs one helper from the application.
 *
 * The base is the MERGE BASE, passed in by CI as
 * `$CI_MERGE_REQUEST_DIFF_BASE_SHA` (#21 AC5). Comparing against `origin/main`'s
 * tip would report someone else's merged change as this branch's breakage, and
 * comparing against a cached artefact would miss the case where `main` moved.
 *
 * `--against-release <tag|latest>` (M75 T75.1) asks the other question: what
 * changed since the contract a release promised. The spec comes from that
 * release's assets (`release.ts`), and the verdict is the same one.
 *
 * With `--merge-base <ref>` beside it (#1417), a breaking change the merge
 * base already has against that release is listed apart and is not this
 * branch's to answer for: `main` may hold an accepted break for days before
 * it is released, and every merge request in between would fail on it.
 *
 * `--all` prints every additive change. Without it a long additive section is
 * a count by rule and its first rows (`INFO_SAMPLE`), so that the verdict is
 * on the first screen of a CI log and not under thousands of lines.
 */
const SPEC = "docs/endpoints/openapi.json";

function readAtRef(ref: string, path: string): unknown {
  try {
    const raw = execFileSync("git", ["show", `${ref}:${path}`], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `could not read ${path} at ${ref}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      base: { type: "string" },
      /** A release tag, or `latest`: compare with the spec that release published. */
      "against-release": { type: "string" },
      /** With `--against-release`: the ref whose breaks are already accepted. */
      "merge-base": { type: "string" },
      /**
       * What let the changes through, set by CI from the merge request's labels
       * (#748): `breaking-change` (a decision) or `false-positive` (a filed
       * tool defect, which must be cited in the description).
       */
      "accepted-by": { type: "string" },
      /** The older spelling of `--accepted-by=breaking-change`, kept for local runs. */
      "allow-breaking": { type: "boolean", default: false },
      file: { type: "string", default: SPEC },
      /** Print every additive change, not a count by rule and the first rows. */
      all: { type: "boolean", default: false },
    },
  });

  const release = values["against-release"];
  if (
    (!values.base && !release) ||
    (values.base && release) ||
    (values["merge-base"] && !release)
  ) {
    console.error(
      "usage: npm run spec:diff -- --base <ref> [--accepted-by=breaking-change|false-positive] [--all]\n" +
        "       npm run spec:diff -- --against-release <tag|latest> [--merge-base <ref>] [--accepted-by=…] [--all]\n" +
        "  <ref> is the MERGE BASE, not origin/main — see the note in this file.",
    );
    process.exit(2);
  }

  const path = values.file ?? SPEC;
  let before: unknown;
  if (release) {
    const source = sourceFromEnv(process.env);
    if (typeof source === "string") {
      console.error(source);
      process.exit(2);
    }
    // Unlike a missing merge base, a release that cannot be read is not passed:
    // the comparison was asked for by name, and "nothing to compare" would read
    // as "nothing broke". Only `latest` before the first release is an answer.
    const found = await releaseSpec(release, { ...source, fetch });
    if (found.kind === "no-release") {
      console.log("No release yet, so no released contract to compare against — passing.");
      process.exit(0);
    }
    console.log(`Compared with the spec release ${found.tag} published.`);
    before = found.spec;
  } else {
    try {
      before = readAtRef(values.base!, path);
    } catch (error) {
      // A base with no spec file is the first merge request after T49.6 landed,
      // and a shallow clone that does not contain the merge base is a CI
      // configuration problem rather than a contract violation. Neither is a
      // reason to fail somebody's pipeline over an API change they did not make.
      console.error(`${error instanceof Error ? error.message : String(error)}`);
      console.error("Nothing to compare against — passing. This is not a contract check result.");
      process.exit(0);
    }
  }

  const after = JSON.parse(readFileSync(path, "utf8")) as unknown;
  let changes = compareSpecs(before, after);
  let inherited: SpecChange[] = [];
  const mergeBase = values["merge-base"];
  if (mergeBase) {
    try {
      const split = splitInherited(changes, compareSpecs(before, readAtRef(mergeBase, path)));
      changes = split.own;
      inherited = split.inherited;
    } catch (error) {
      // The same reading as a merge base that cannot be read above, turned the
      // safe way round: nothing is set aside, and every break is the branch's.
      console.error(`${error instanceof Error ? error.message : String(error)}`);
      console.error("The merge base could not be read, so no change is counted as inherited.");
    }
  }

  // Printed whether or not it fails, including under the label (#21 AC3): the
  // label makes a breaking change a decision somebody recorded, not one nobody
  // can see.
  //
  // Everything a reader must act on comes whole: the breaking and unclassified
  // changes, the inherited breaks and the verdict. Only the additive list is
  // bounded, in both modes, since a log cut above the verdict answers nothing.
  process.stdout.write(formatChanges(changes, values.all ? {} : { sample: INFO_SAMPLE }));
  process.stdout.write(formatInherited(inherited));

  const requested =
    values["accepted-by"] ?? (values["allow-breaking"] ? "breaking-change" : undefined);
  if (
    requested !== undefined &&
    requested !== "breaking-change" &&
    requested !== "false-positive"
  ) {
    console.error(`--accepted-by must be breaking-change or false-positive, not "${requested}"`);
    process.exit(2);
  }
  const result = verdict(changes, {
    ...(requested ? { acceptedBy: requested as AcceptedBy } : {}),
    // Only CI has it, and only on a merge request pipeline. Absent, an override
    // cannot cite anything and is refused — which is the point.
    ...(process.env.CI_MERGE_REQUEST_DESCRIPTION
      ? { description: process.env.CI_MERGE_REQUEST_DESCRIPTION }
      : {}),
  });
  console.log(result.summary);
  process.exit(result.exitCode);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
});
