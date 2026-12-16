import { describe, expect, it } from "vitest";
// @ts-expect-error — a plain .mjs script, imported for the one function worth pinning.
import { scanDeclared } from "../../scripts/gitlab/closes-audit.mjs";

/**
 * The scanner behind the post-merge audit (#699).
 *
 * ## Why this is a test and not a glance at the regex
 *
 * The audit compares what we DECLARED against what GitLab EXECUTED, and the declared
 * side is scanned here. A scanner that misses a form GitLab honours reports a reference
 * as "parsed by GitLab and not declared by us" — an accusation against the tracker for
 * something the scanner did — and one that invents a reference reports a closure that
 * never had to happen. Both readings are worse than no audit, because both look like
 * findings.
 *
 * ## The discriminator
 *
 * The plausible broken implementation is *find every `#\\d+` in the text* — it is
 * shorter, it passes any test built from text where every reference is a closing one,
 * and it is wrong: a merge request body mentions issues it does not close constantly.
 * So the corpus below includes references that must NOT be picked up, and they are the
 * cases that separate the two implementations.
 */

const scan = (text: string) =>
  scanDeclared(text, "quarkino/themes/quarkino-core") as {
    path: string;
    iid: number;
  }[];
const iids = (text: string) => scan(text).map((ref) => ref.iid);

describe("scanning a merge request for the references it declares (#699)", () => {
  it("reads GitLab's whole closing vocabulary, not just the word everybody writes", () => {
    // Every one of these closes an issue. A scanner that knew only `Closes` would
    // report the rest as GitLab closing something nobody asked it to.
    for (const keyword of [
      "Close",
      "Closes",
      "Closed",
      "Closing",
      "Fix",
      "Fixes",
      "Fixed",
      "Fixing",
      "Resolve",
      "Resolves",
      "Resolved",
      "Resolving",
      "Implement",
      "Implements",
      "Implemented",
      "Implementing",
    ]) {
      expect(iids(`${keyword} #42`), `"${keyword}" closes an issue and was not read`).toEqual([42]);
      expect(iids(`${keyword.toLowerCase()} #42`)).toEqual([42]);
    }
  });

  it("🔒 does not treat every reference as a closing one", () => {
    // The whole point. These are the mentions a body is full of.
    expect(
      iids("Follows #12 and supersedes #13. See #14."),
      "a bare mention is not a closure",
    ).toEqual([]);
    expect(iids("Related to #12"), "").toEqual([]);
    expect(iids("Blocked by #99")).toEqual([]);
    // A keyword inside a longer word is not the keyword.
    expect(iids("Undisclosed #5"), "`disclosed` contains `closed` and closes nothing").toEqual([]);
    expect(iids("Prefixes #6"), "`Prefixes` contains `fixes`").toEqual([]);
  });

  it("reads a list, and keeps its order — the order IS the evidence", () => {
    // GitLab executes a contiguous prefix and abandons the tail, so where a reference
    // sits in the list is the finding. A scanner returning a Set would destroy it.
    expect(iids("Closes #1, #2 and #3")).toEqual([1, 2, 3]);
    expect(iids("Closes #3, #1, #2")).toEqual([3, 1, 2]);
    expect(iids("Fixes #7 & #8")).toEqual([7, 8]);
    expect(iids("Closes: #4")).toEqual([4]);
  });

  it("reads cross-project references, and defaults the bare ones to this project", () => {
    expect(scan("Closes other/repo#5")).toEqual([{ path: "other/repo", iid: 5 }]);
    expect(scan("Closes #5")).toEqual([{ path: "quarkino/themes/quarkino-core", iid: 5 }]);
    // A qualified and a bare reference to the same issue are the same issue, and the
    // audit compares against GitLab's fully-qualified form.
    expect(scan("Closes quarkino/themes/quarkino-core#5")[0]).toEqual({
      path: "quarkino/themes/quarkino-core",
      iid: 5,
    });
  });

  it("reads a real commit message, which is the shape it actually meets", () => {
    const message = [
      "fix(export): the guard measured an empty corpus",
      "",
      "The assertion iterated 30 deduplicated section names and called it 69 models.",
      "See #697 for the sibling case.",
      "",
      "Closes #693",
    ].join("\n");
    expect(iids(message), "the mention of #697 is not a closure; #693 is").toEqual([693]);
  });
});
