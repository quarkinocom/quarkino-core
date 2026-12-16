import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error — a plain .mjs script, imported for the two functions worth pinning.
import { headMatches, shaArgument } from "../../scripts/gitlab/closes-audit.mjs";

/**
 * `--sha`, the flag that tells the audit to wait for a push to land (#753).
 *
 * ## Why this is worth a test
 *
 * The flag's whole purpose is to stop the audit reading `closes_issues` before
 * GitLab has recomputed it — an answer about the previous revision, which the
 * script's own comment calls "indistinguishable from the right one". The
 * comparison behind it was `mr.sha !== sha`: GitLab's forty characters against
 * whatever the caller typed, which is the eight-character form every other
 * command in this repository prints. It could never be equal, so the wait
 * never succeeded and every run printed
 *
 *   warning: merge request head is f46e763b, expected f46e763b
 *
 * because both sides were truncated to the same width before display. Observed
 * on !130. A message that shows two identical values cannot show a difference,
 * which is how a comparison that never matched went a whole round unnoticed.
 */

const HEAD = "f46e763b9d0a4c6ef1e2b3d4a5c6e7f8091a2b3c";

const match = headMatches as (head: unknown, want: string) => boolean;
const parse = shaArgument as (argv: string[]) => string | undefined;

describe("--sha compares a prefix, not two truncations (#753)", () => {
  it("accepts the short form every other command in this repo prints", () => {
    expect(match(HEAD, HEAD.slice(0, 8))).toBe(true);
    // The discriminator: this is the comparison that was there, on the very
    // values the tool is used with. If it were still equality, the line above
    // would be false and the wait loop could not terminate on a match.
    expect(HEAD === HEAD.slice(0, 8)).toBe(false);
  });

  it("accepts the full form, and git's shortest abbreviation", () => {
    expect(match(HEAD, HEAD)).toBe(true);
    expect(match(HEAD, HEAD.slice(0, 7))).toBe(true);
  });

  it("still says no to a different revision — the warning must survive the fix", () => {
    expect(match(HEAD, "deadbeef")).toBe(false);
    // A prefix in the wrong direction is not a match: a caller waiting for the
    // full sha of a revision the server has not seen must keep waiting.
    expect(match(HEAD.slice(0, 8), HEAD)).toBe(false);
  });

  it("says no rather than throwing when the server sent no head", () => {
    expect(match(undefined, "f46e763b")).toBe(false);
    expect(match(null, "f46e763b")).toBe(false);
  });
});

describe("an argument that cannot be a sha is refused, not waited on", () => {
  const argv = (...rest: string[]) => ["node", "closes-audit.mjs", "snapshot", "130", ...rest];

  it("returns nothing when the flag is absent", () => {
    expect(parse(argv())).toBeUndefined();
  });

  it("normalises case, so a sha pasted from anywhere works", () => {
    expect(parse(argv("--sha", "F46E763B"))).toBe("f46e763b");
    expect(parse(argv("--sha", HEAD.toUpperCase()))).toBe(HEAD);
  });

  for (const [label, value] of [
    ["a typo", "f46e76"],
    ["not hex", "zzzzzzzz"],
    ["a branch name", "feat/m59-reporting-depth"],
    ["longer than a sha", `${HEAD}0`],
    ["the next flag, because the value was forgotten", "--wait"],
  ] as const) {
    it(`refuses ${label}`, () => {
      expect(() => parse(argv("--sha", value))).toThrow(/7 to 40 hex/);
    });
  }

  it("refuses the flag with nothing after it", () => {
    expect(() => parse(argv("--sha"))).toThrow(/got nothing/);
  });
});

/**
 * The wiring, which the two suites above cannot see.
 *
 * `mergeRequest` does network I/O and is not exported, so nothing here can
 * observe that the loop calls `headMatches` rather than comparing again. This
 * reads the source instead — a weak test, and it pins the exact defect: an
 * equality comparison between the head and the argument is the bug, and it
 * must not come back.
 */
describe("the loop uses the prefix comparison", () => {
  const SOURCE = readFileSync(
    fileURLToPath(new URL("../../scripts/gitlab/closes-audit.mjs", import.meta.url)),
    "utf8",
  );

  it("compares by prefix in both the wait and the warning", () => {
    expect(SOURCE).toContain("headMatches(mr.sha, sha)");
    expect(SOURCE).not.toMatch(/mr\.sha\s*[!=]==\s*sha/);
  });

  it("prints the head in full, at a width where a difference can be seen", () => {
    // The CALL, not the prose — the comment above it quotes the old message
    // verbatim, so a text search for the message finds the wrong copy first.
    const warning = /console\.warn\(([\s\S]{0,400}?)\);/.exec(SOURCE)?.[1];
    expect(warning, "no console.warn found — this test is measuring nothing").toBeDefined();
    expect(warning).toContain("${mr.sha}");
    expect(warning).not.toContain("slice(0, 8)");
  });
});
