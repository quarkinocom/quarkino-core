## Summary

Everything a parallel session needs to take a whole milestone from its breakdown
to a merge request, unattended — plus the answers to every open question M36 and
M37 were still carrying.

Three commits: the decisions, the tooling, the operating manual.

## Scope

No application code. Documents, one new script, one eslint ignore, and a
feature mode on the existing worktree script.

## Key changes

### The decisions — the part that makes unattended work possible

Both breakdowns ended with owner gates and open questions. A session handed one
of those either stalls or guesses, and guessing is how a codebase acquires its
second way of doing something. Each is now answered in
`## Decisions taken, 2026-08-28`, **and folded into the task it affects as a
numbered acceptance criterion** rather than left as prose somebody has to notice.

Three build less now, and each says what that costs later:

|           | Decision                                                  | What holds the door open                                                                                                                                                               |
| --------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D36.1** | Presigned uploads deferred; M36 is nine tasks, not twelve | T36.1c gains an AC: enforcement is a pure function of `(policyId, declaredSize, declaredMime, observedBytes)` with **no reference to the request**, callable from a later confirm step |
| **D36.3** | Policies are instance-wide                                | Per-tenant would be an `OrganizationSetting`-shaped overlay (#153), never a scoping column — additive, not a rewrite                                                                   |
| **D37.1** | Five models history-tracked at launch                     | The set is a registry; adding a sixth is one entry, removing one after it has grown the largest table in the system is not                                                             |

Two are researched rather than asserted:

- **D36.2 — deleting an attached asset is refused, with its usages named.** What
  content systems do; what this repository already did one milestone earlier
  (T35.2c); and the only safe answer when content-addressed keys mean two assets
  can share bytes.
- **D37.2 — an operator's remark about a customer is that customer's personal
  data.** _Nowak_ (C-434/16, CJEU) holds that an assessor's comments about a
  person are that person's data, and the commentary is blunt that blanket
  exemptions for "internal notes" do not exist. Article 15(4) is why the
  author's identity stays out. So `Remark` is `export: "summary"` — body and
  date, not the author. **Flagged for counsel**, with the reasoning recorded
  precisely enough to ask in one sentence.

### The tooling

- **`scripts/gitlab/issue-status.mjs`** — claim and release from the command
  line, using the existing status labels. It refuses to claim something already
  in progress: two sessions on one milestone is not a merge conflict, it is two
  people writing the same file from different directories and neither finding
  out until a rebase.
- **`scripts/worktree/new.sh` gains `WT_MODE=feature` and `WT_BRANCH`.** It
  hardcoded a QA branch name and printed the QA brief. The isolation — own
  databases, own Redis, and a self-test that proves it rather than assuming
  it — is identical either way.
- **eslint stops walking `.claude/`**, which is where a parallel worktree lands.
  A second copy of the repository under the first produced **13,474** parse
  errors about competing tsconfig roots and broke the gate for everyone. Fixed
  structurally rather than by remembering to delete a directory.

### The operating manual

`parallel-sessions` was written for an M30 QA bundle and forbids exactly the
files a feature milestone is made of. `parallel-milestones` is its sibling: a
**registry protocol** for the eight shared files, six mechanical and two
dangerous.

The two dangerous ones are escalations, not judgement calls:

- **Migration order** — two sessions never collide on the file and always can on
  the order, so a migration may reference only tables that existed when the
  branch was cut.
- **Pinned counts** — a count raised by two sessions is right in both worktrees
  and silently wrong once merged, so it is reported with old and new values
  rather than quietly re-fixed after a rebase.

`/do-milestone` drives it, and insists on the two things that make unattended
work possible: read the decisions before the first edit, and **report an
unanswered question rather than deciding it** — a decision made in a worktree is
invisible until it is already load-bearing.

## Testing & verification

`typecheck` · `lint` · `format:check` · `gen:inventory:check` ·
`gen:bundles:check` clean. Full suite **430 files / 3,591 tests, exit 0** —
unchanged, as expected for a change with no application code.

`issue-status` was round-tripped against a live issue: claim, refuse-double-claim
(exit 2), release, and the claimed listing empty again.

## Behavior / compatibility

No application change. The worktree script's default behaviour is untouched —
`WT_MODE` defaults to `qa`.

## Migrations & ops

None.

## Security 🔒

No security-relevant application change. `issue-status.mjs` reuses `gl.mjs`,
which takes its token from `glab`'s own store — no second credential and nothing
in the repository.

## Refs

Prepares #52 (M36) and #58 (M37) for dispatch. M36's presigned tasks — #50,
#202, #203, #204 — are labelled `status::deferred` with the reason and the
reopening condition on each.
