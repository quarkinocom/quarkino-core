import { describe, expect, it } from "vitest";
// A plain `.mjs` script with no declarations, imported for the functions worth
// pinning. Taken as a NAMESPACE and destructured, rather than named imports with
// a `@ts-expect-error` above them: a named-import list grows past the print width
// the moment a fourth name is added, prettier splits it, the module specifier
// moves off the line the directive covers, and one suppression silently stops
// suppressing. That is how this file broke `main` on 2026-09-06 — the directive
// was still there and the error had moved out from under it.
// @ts-expect-error — no declaration file for a plain .mjs script.
import * as issueStatus from "../../scripts/gitlab/issue-status.mjs";

const { claimRefusal, classifyTarget, partitionTargets, resolveMilestone, splitForce } =
  issueStatus as {
    claimRefusal: (
      issue: TestIssue & { closed_at?: string | null },
      wanted: string,
      context?: { closedBy?: string[] },
    ) => string | null;
    splitForce: (argv: string[]) => { args: string[]; force: boolean };
    classifyTarget: (raw: string | undefined) => {
      kind: string;
      reason?: string;
      iid?: number;
      name?: string;
    };
    partitionTargets: (
      issues: TestIssue[],
      wanted: string,
      kind: string,
    ) => { apply: TestIssue[]; skip: { issue: TestIssue; reason: string }[] };
    resolveMilestone: (
      milestones: { id: number; title: string }[],
      needle: string,
    ) => {
      ok: boolean;
      milestone?: { id: number; title: string };
      reason?: string;
      candidates: { title: string }[];
    };
  };

interface TestIssue {
  iid: number;
  state: string;
  title: string;
  labels: string[];
}

/**
 * The milestone resolver behind the claim step (#458's root cause).
 *
 * ## Why this is a test and not a glance at the matcher
 *
 * `issue-status.mjs doing <target>` is the mutual-exclusion mechanism of the whole
 * parallel-milestone programme: `status::in-progress` is how one session tells the
 * others that work is taken. Until 2026-09-05 its target was an issue number and the
 * flow told a lane to use "the epic issue" — but the epic series ends at #116 / M48,
 * so for the fourteen milestones since (M52–M68) there was no valid target at all.
 *
 * That never surfaced as an error, and the reason is the thing this test exists to
 * prevent: **the old command accepted any integer, so a guessed iid SUCCEEDED on
 * somebody else's issue.** M61 wrote `status::in-review` onto #458 — `IDEA-45.8
 * "Duplicate as template"`, milestone M52 — and the command reported success. A claim
 * landing that way is worse than a failure, because `in-progress` on an issue nobody is
 * touching reads as *someone has this* and stops the next session picking that work up.
 *
 * ## The discriminator
 *
 * The plausible broken implementation is *return the first milestone whose title starts
 * with the needle*. It is shorter, it passes every test built from well-formed inputs,
 * and it is wrong in exactly the direction that caused the incident: it resolves `M6` to
 * M60 or M62a depending on listing order and reports a confident success.
 *
 * So the cases that matter here are the REFUSALS. A resolver may return one milestone or
 * refuse; it may never pick a best match. Ambiguity and absence are both errors, and
 * both must name the candidates so the caller can choose — offering candidates is not
 * the same as choosing one, and the difference is the whole fix.
 */

type Milestone = { id: number; title: string };
type Resolution =
  | { ok: true; milestone: Milestone }
  | { ok: false; reason: "none" | "ambiguous"; candidates: Milestone[] };

const resolve = (milestones: Milestone[], needle: string): Resolution =>
  resolveMilestone(milestones, needle) as Resolution;

/** The real board's shape, including the three ids that are prefixes of each other. */
const BOARD: Milestone[] = [
  { id: 453, title: "M52 — Curated Collections & Editorial Ordering" },
  { id: 460, title: "M60 — Media Depth & Direct Uploads" },
  { id: 462, title: "M61 — Translation & AI Economics" },
  { id: 463, title: "M62 — White-label & Locale Readiness" },
  { id: 474, title: "M62a — Locale Readiness" },
  { id: 475, title: "M62b — Instance Readiness" },
  { id: 473, title: "M68 — Round-5 Correctness Tail" },
];

describe("resolveMilestone", () => {
  it("resolves the id token a lane actually holds", () => {
    const found = resolve(BOARD, "M61");
    expect(found.ok).toBe(true);
    expect(found.ok && found.milestone.id).toBe(462);
  });

  it("resolves the full title a human pastes from the board", () => {
    const found = resolve(BOARD, "M61 — Translation & AI Economics");
    expect(found.ok).toBe(true);
    expect(found.ok && found.milestone.id).toBe(462);
  });

  it("refuses a truncated id rather than picking the first match", () => {
    // The incident's shape. `M6` is a prefix of five ids here; a resolver that returns
    // a best match hands the lane one of them and reports success.
    const found = resolve(BOARD, "M6");
    expect(found.ok).toBe(false);
    expect(found.ok === false && found.reason).toBe("none");
  });

  it("offers the near misses as candidates without choosing one", () => {
    const found = resolve(BOARD, "M6");
    expect(found.ok).toBe(false);
    const titles = found.ok === false ? found.candidates.map((m) => m.title) : [];
    expect(titles).toContain("M60 — Media Depth & Direct Uploads");
    expect(titles).toContain("M61 — Translation & AI Economics");
    expect(titles).toContain("M68 — Round-5 Correctness Tail");
    // Offering is not choosing: there is no milestone on a refusal, whatever it lists.
    expect(found).not.toHaveProperty("milestone");
  });

  it("does not let a longer id swallow a shorter one", () => {
    // `M62` and `M62a` both exist and the exact token must win. A `startsWith` matcher
    // resolves `M62` to whichever of the three the listing happens to yield first.
    const found = resolve(BOARD, "M62");
    expect(found.ok).toBe(true);
    expect(found.ok && found.milestone.title).toBe("M62 — White-label & Locale Readiness");

    const suffixed = resolve(BOARD, "M62a");
    expect(suffixed.ok).toBe(true);
    expect(suffixed.ok && suffixed.milestone.id).toBe(474);
  });

  it("matches the id token case-insensitively", () => {
    const found = resolve(BOARD, "m61");
    expect(found.ok).toBe(true);
    expect(found.ok && found.milestone.id).toBe(462);
  });

  it("refuses a name no milestone carries", () => {
    const found = resolve(BOARD, "M99");
    expect(found.ok).toBe(false);
    expect(found.ok === false && found.reason).toBe("none");
    expect(found.ok === false && found.candidates).toEqual([]);
  });

  it("reports a duplicated id as ambiguous instead of taking either", () => {
    // A board defect rather than a caller mistake — and the resolver must not paper over
    // it. Picking one would make the claim land on a coin flip.
    const twins: Milestone[] = [
      { id: 1, title: "M70 — First" },
      { id: 2, title: "M70 — Second" },
    ];
    const found = resolve(twins, "M70");
    expect(found.ok).toBe(false);
    expect(found.ok === false && found.reason).toBe("ambiguous");
    expect(found.ok === false && found.candidates).toHaveLength(2);
  });

  it("does not split an id on the hyphen inside a milestone's own name", () => {
    // `M68 — Round-5 Correctness Tail` contains a hyphen after the em dash. A resolver
    // that tokenised on the first hyphen rather than the em dash would take the id to be
    // `M68 — Round` and never match anything a lane types.
    const found = resolve(BOARD, "M68");
    expect(found.ok).toBe(true);
    expect(found.ok && found.milestone.id).toBe(473);
  });

  it("ignores surrounding whitespace on the needle", () => {
    const found = resolve(BOARD, "  M61  ");
    expect(found.ok).toBe(true);
    expect(found.ok && found.milestone.id).toBe(462);
  });
});

/**
 * The target grammar (#710), which is the half of the fix that refuses.
 *
 * The old grammar had one rule — *an integer is an issue number* — and therefore could
 * not tell a number somebody looked up from one they remembered, because both are
 * integers. Every guess it received, it honoured. The new grammar has no form a
 * remembered number falls into by accident.
 *
 * The plausible broken implementation here is *strip a leading `#` if present, then
 * treat digits as an issue*. It passes every well-formed input and reintroduces the
 * defect exactly, because `458` and `#458` become the same thing again.
 */
describe("classifyTarget", () => {
  it("refuses a bare number — the form a guess arrives in", () => {
    const form = classifyTarget("458") as { kind: string; reason?: string };
    expect(form.kind).toBe("invalid");
    expect(form.reason).toBe("bare-number");
  });

  it("accepts an issue only when the # says one was meant", () => {
    const form = classifyTarget("#458") as { kind: string; iid?: string };
    expect(form.kind).toBe("issue");
    expect(form.iid).toBe("458");
  });

  it("reads an unadorned name as a milestone", () => {
    const form = classifyTarget("M61") as { kind: string; name?: string };
    expect(form.kind).toBe("milestone");
    expect(form.name).toBe("M61");
  });

  it("reads a full milestone title as a milestone, dash and all", () => {
    const form = classifyTarget("M68 — Round-5 Correctness Tail") as {
      kind: string;
      name?: string;
    };
    expect(form.kind).toBe("milestone");
    expect(form.name).toBe("M68 — Round-5 Correctness Tail");
  });

  it("refuses a # that is not followed by a number", () => {
    const form = classifyTarget("#M61") as { kind: string; reason?: string };
    expect(form.kind).toBe("invalid");
    expect(form.reason).toBe("not-a-number");
  });

  it("refuses an empty or missing target rather than defaulting", () => {
    for (const raw of [undefined, "", "   "]) {
      const form = classifyTarget(raw) as { kind: string; reason?: string };
      expect(form.kind).toBe("invalid");
      expect(form.reason).toBe("empty");
    }
  });

  it("does not let whitespace smuggle a bare number past the refusal", () => {
    // ` 458 ` is the same guess with a space on it. A classifier that tested the raw
    // string instead of the trimmed one would pass it straight through as a milestone
    // name, and the resolver would then report "no milestone is named 458" — a refusal,
    // but for the wrong reason and with advice that does not fit the mistake.
    const form = classifyTarget(" 458 ") as { kind: string; reason?: string };
    expect(form.kind).toBe("invalid");
    expect(form.reason).toBe("bare-number");
  });
});

// ---------------------------------------------------------------------------
// partitionTargets — what a MILESTONE-wide status change must not overwrite.
//
// Both incidents behind these tests happened on 2026-09-05, minutes apart and
// in different lanes: `doing M60` swept #211 (open, blocked on a milestone
// outside the round) and #210 (closed, deferred) into in-progress, and
// `doing M62b` did the same to #672 (closed). Two lanes noticed and repaired it
// by hand. The third would not have, and `status::in-progress` on an issue
// nobody is touching reads as *someone has this*.
// ---------------------------------------------------------------------------

const issue = (iid: number, state: string, ...labels: string[]): TestIssue => ({
  iid,
  state,
  title: `#${iid}`,
  labels,
});

describe("partitionTargets", () => {
  it("leaves a closed issue alone in a milestone sweep", () => {
    const { apply, skip } = partitionTargets(
      [issue(1, "opened", "status::ready"), issue(672, "closed", "status::deferred")],
      "status::in-progress",
      "milestone",
    );
    expect(apply.map((i) => i.iid)).toEqual([1]);
    expect(skip).toEqual([{ issue: expect.objectContaining({ iid: 672 }), reason: "closed" }]);
  });

  it("leaves an OPEN issue parked at blocked alone — #211's case exactly", () => {
    const { apply, skip } = partitionTargets(
      [issue(211, "opened", "status::blocked"), issue(727, "opened", "status::ready")],
      "status::in-progress",
      "milestone",
    );
    expect(apply.map((i) => i.iid)).toEqual([727]);
    expect(skip.map((entry) => entry.reason)).toEqual(["status::blocked"]);
  });

  it("leaves deferred and declined alone too", () => {
    const { skip } = partitionTargets(
      [issue(2, "opened", "status::deferred"), issue(3, "opened", "status::declined")],
      "status::in-review",
      "milestone",
    );
    expect(skip.map((s) => s.reason)).toEqual(["status::deferred", "status::declined"]);
  });

  it("writes a parked issue when the wanted status IS its parked one", () => {
    // Re-blocking something already blocked is a no-op, not a refusal — and the
    // caller should not have to special-case it.
    const { apply } = partitionTargets(
      [issue(211, "opened", "status::blocked")],
      "status::blocked",
      "milestone",
    );
    expect(apply.map((i) => i.iid)).toEqual([211]);
  });

  it("writes everything when ONE issue is named explicitly", () => {
    // You cannot name an issue by accident, and un-parking one deliberately is a
    // real thing to want. Only the query-selected sweep has to be conservative.
    const { apply, skip } = partitionTargets(
      [issue(211, "opened", "status::blocked")],
      "status::in-progress",
      "issue",
    );
    expect(apply.map((i) => i.iid)).toEqual([211]);
    expect(skip).toEqual([]);
  });

  it("writes DONE onto a closed issue — the one status closure is the reason for", () => {
    // The defect this test pins. Every other status describes work in flight, so a
    // closed issue swept into it is the 2026-09-05 incident. `done` describes work
    // that ENDED, and the way an issue ends is by being closed — so skipping closed
    // meant `done <milestone>` could only act on issues that were not done. After a
    // merge closed all three of M66's, the command refused and the milestone sat
    // closed-but-`in-review` until the labels were moved by hand. Twice: M65, then
    // M66.
    const { apply, skip } = partitionTargets(
      [issue(427, "closed", "status::in-review"), issue(430, "closed", "status::in-review")],
      "status::done",
      "milestone",
    );
    expect(apply.map((i) => i.iid)).toEqual([427, 430]);
    expect(skip).toEqual([]);
  });

  it("still refuses to call a DECLINED issue done, closed though it is", () => {
    // Closed for the opposite reason. Declined and deferred are decisions somebody
    // wrote down, and `done` arriving from a milestone sweep must not overwrite one
    // with a merge's side effect — so `closed` opening up for `done` may not open
    // the parked check with it.
    const { apply, skip } = partitionTargets(
      [issue(210, "closed", "status::declined"), issue(211, "closed", "status::deferred")],
      "status::done",
      "milestone",
    );
    expect(apply).toEqual([]);
    expect(skip.map((s) => s.reason)).toEqual(["status::declined", "status::deferred"]);
  });

  it("refuses to call an OPEN issue done — that is #699's tail drop, not a status", () => {
    // The other direction, and the reason `done` cannot simply ignore state. An
    // issue still open after its merge means the `Closes` list did not execute to
    // the end. Labelling it done is precisely how that stops being visible.
    const { apply, skip } = partitionTargets(
      [issue(433, "closed", "status::in-review"), issue(434, "opened", "status::in-review")],
      "status::done",
      "milestone",
    );
    expect(apply.map((i) => i.iid)).toEqual([433]);
    expect(skip).toEqual([
      { issue: expect.objectContaining({ iid: 434 }), reason: "still open — nothing closed it" },
    ]);
  });

  it("keeps an ordinary in-progress issue in the target — the guard still sees it", () => {
    // The claim guard runs on what partitionTargets returns, so an already-held
    // issue must survive the partition or a second lane could claim it silently.
    const { apply } = partitionTargets(
      [issue(9, "opened", "status::in-progress")],
      "status::in-progress",
      "milestone",
    );
    expect(apply.map((i) => i.iid)).toEqual([9]);
  });
});

describe("claimRefusal — finished work is not claimed again (#995)", () => {
  const issue = (state: string, labels: string[], closed_at: string | null = null) => ({
    iid: 781,
    state,
    title: "T30.157 — Recurring exports",
    labels,
    closed_at,
  });

  it("refuses to claim a CLOSED issue, naming when and by which MR — #781's case exactly", () => {
    const reason = claimRefusal(
      issue("closed", ["status::in-review"], "2026-09-13T10:00:00Z"),
      "status::in-progress",
      { closedBy: ["!216"] },
    );
    expect(reason).toContain("closed 2026-09-13");
    expect(reason).toContain("!216");
    expect(reason).toContain("Re-open it first");
  });

  it("refuses to claim an open issue in review or done — the work is finished", () => {
    expect(claimRefusal(issue("opened", ["status::in-review"]), "status::in-progress")).toContain(
      "in-review",
    );
    expect(claimRefusal(issue("opened", ["status::done"]), "status::in-progress")).toContain(
      "status::done",
    );
  });

  it("refuses to send a closed issue back to review", () => {
    expect(claimRefusal(issue("closed", ["status::done"]), "status::in-review")).toContain(
      "does not go back to review",
    );
  });

  it("claims an ordinary open issue — the refusal is not a blanket one", () => {
    // The positive control: without it, a function that refused everything
    // would pass every test above.
    for (const labels of [["status::ready"], ["status::backlog"], ["status::blocked"], []]) {
      expect(
        claimRefusal(issue("opened", labels), "status::in-progress"),
        labels.join(),
      ).toBeNull();
    }
  });

  it("still lets a closed issue be marked done — the one status closure is the reason for", () => {
    expect(claimRefusal(issue("closed", ["status::in-review"]), "status::done")).toBeNull();
  });
});

describe("splitForce", () => {
  it("takes --force out from wherever it was typed", () => {
    expect(splitForce(["doing", "#781", "--force", "reworking", "it"])).toEqual({
      args: ["doing", "#781", "reworking", "it"],
      force: true,
    });
    expect(splitForce(["--force", "doing", "#781"]).force).toBe(true);
  });

  it("leaves a note that merely contains the letters alone", () => {
    expect(splitForce(["doing", "#1", "--forced-rework", "note"])).toEqual({
      args: ["doing", "#1", "--forced-rework", "note"],
      force: false,
    });
  });
});
