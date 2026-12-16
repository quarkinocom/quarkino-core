# Three tools, before round 9 starts

Round 9 dispatches five milestone lanes into five fresh worktrees. These three defects all sit on
the path every one of those lanes walks, and each was found by a round-8 lane using the tool for
its intended purpose. They are cheap to fix in a quiet tree and expensive to fix under five live
lanes — which is why two of them were deliberately deferred rather than repaired in flight.

- Branch `fix/pre-round-9-tooling`, base `17c2fa0e`
- One commit per issue, each carrying its own `Closes` — the reliable execution vector (#699)

---

## Summary

**#733 is the only real blocker.** A checkout where `vendor/` has never been populated fails 15
tests across three files, every one an `ENOENT` inside a font parser. Nothing in `npm ci`
provisions it, and no round-8 worktree came from the one script that does. Five lanes were about to
meet those 15 failures on their first gate run, in files they had just edited.

**#744** made `spec:diff` call a required property of a **new optional** request object a breaking
change. Every lane that adds an optional nested object hits it, and the workaround is a
`breaking-change` label — which `docs/api-versioning.md` reserves for "yes, and here is who
agreed", not for silencing a false positive.

**#753** broke the flag that exists to stop the closes-audit reading GitLab's answer about the
previous revision. It compared a full sha to a short one, so the wait could never succeed and the
warning printed the same eight characters twice.

## Scope

| issue | area                                      | commit                                                                    |
| ----- | ----------------------------------------- | ------------------------------------------------------------------------- |
| #733  | `pretest` guard for the vendored renderer | `fix(test): stop the suite when the renderer was never vendored`          |
| #744  | `scripts/spec-diff/lib.ts`                | `fix(spec-diff): a required leaf of a NEW optional object is not a break` |
| #753  | `scripts/gitlab/closes-audit.mjs`         | `fix(closes-audit): --sha compares a prefix, so the wait can succeed`     |

## Key changes

### #733 — a `pretest` guard, not provisioning on demand

`scripts/vendor/check-renderer.ts` checks the three artefacts and, if any is missing, prints one
message naming `node scripts/vendor/renderer.mjs` and stops before vitest starts.

Three decisions worth stating:

- **A guard, not a download.** `renderer.mjs` fetches ~40 MB. A test command that reaches the
  network on its own is a worse surprise than the one being fixed.
- **The files, not the directory.** A half-extracted `vendor/` is the case that produced the
  confusing failure in the first place.
- **The paths come from `typst.ts`.** The same values the renderer resolves, `TYPST_VENDOR_BIN`
  included — so a checkout pointed at a toolchain elsewhere still passes, and moving the vendored
  files cannot leave the guard testing an address nothing uses.

This is the repository's first `pre*` npm hook. It is shared machinery every gate run passes
through, which is exactly why #733 was held back from round 8: introducing one under five live
lanes trades a problem a broadcast had already solved for one that could take all five gates down
at once.

### #744 — the escape is narrower than the issue proposed

`required` is built per object, so `anomalyRule.band` counted as required because it is required
_within_ `anomalyRule`, and nothing asked whether an ancestor was optional. The issue suggested
skipping any required field under an optional parent. **That is too wide, and this branch does not
do it**: an _old_ optional object gaining a required property is a genuine break, because callers
are already sending it in its old shape. What makes a requirement unreachable is that the parent is
**new** — optional, so it can be omitted, and absent from the previous spec, so nobody is sending
it yet. Either condition without the other admits a real break.

`request-property-became-required` deliberately does **not** get the same test. It only fires for a
field the previous spec already declared, and such a field has every ancestor declared too, so the
escape could never apply. Writing it there would advertise a case it does not cover.

### #753 — a prefix, a full head, and a refusal

Three changes: compare `mr.sha` on a prefix; print the head in full, at a width where a difference
can be seen; and refuse an argument that cannot be a sha, **before the first request**, so a typo
fails in a second rather than after a minute of waiting for a revision that cannot exist.

## Testing & verification

**Gate at the time of opening: nine of ten green, the suite still running** — typecheck, lint,
build, `format:check`, the four generators and `spec:diff` all exit 0 with `TEST_WORKERS=5`. The
suite is the tenth and its verdict is added here when it lands; CI runs the same ten.

`format:check` needed a fourth commit that is nobody's fault but mine: `17c2fa0e` left a stray
blank line in `docs/milestones/lane-contract.md`, so the check has been red on `main` since round
8 closed. A documentation edit made after the gate had already run on the code is the one shape of
change that reaches `main` without the gate seeing its final state.

**#733 — verified by removing an artefact and reading what it prints,** which is the only way to
check a change whose whole value is its message. One face moved aside, `npm test` run, output read
in full, face restored and its sha256 compared: the message is the _only_ output, the suite never
starts, and the whole guard costs 0.26 s against a run that takes minutes.

**#744 — five cases, in both directions, and two sabotage runs.** Removing the escape turns exactly
the two silence cases red and leaves the three breaking cases green; removing the array-segment
handling turns exactly the new-required-array case red. Each result therefore testifies about its
own subject.

**#753 — 14 cases** over the prefix comparison and the argument parser, plus a source-level check
of the wiring, since `mergeRequest` does network I/O and is not exported. That last one is a weak
test and it names the exact defect: an equality comparison between the head and the argument must
not come back. The parser was also exercised from the command line — a typo, a non-hex string and
a missing value each exit 2 before any request.

## Behavior / compatibility

- `npm test` gains a precondition. Where the renderer is vendored — CI, the Docker image,
  `scripts/worktree/new.sh`, any checkout that has run the script once — nothing changes.
- `spec:diff` reports strictly fewer breaking changes, and only in the case argued above. The three
  new breaking-direction tests are what holds the line.
- `closes-audit --sha` accepts both the short and full forms where it previously accepted neither.

## Migrations & ops

None. No schema change, no new dependency, no configuration.

CI already runs `node scripts/vendor/renderer.mjs` in `before_script` on every shard
(`.gitlab-ci.yml:202`), ahead of `npm ci`, so the new hook cannot fire there.

## Security 🔒

No security-relevant changes. The guard reads three paths and never writes; the vendor script's
sha256 verification is untouched and still the only thing that installs anything.

## Reviewer guide

Start with `scripts/spec-diff/lib.ts` — `underNewOptionalParent` and the comment above it are the
only place in this branch where the judgement could be wrong, and the two tests that keep it honest
are the ones asserting a break _is_ still reported.

## Refs

Closes #733, #744, #753 — each also declared on its own commit.

## Checklist

- [x] All ACs met / DoD passed
- [ ] Green gate: nine of ten at open; the suite is running and its result goes here
- [x] Guards proven non-vacuous by sabotage, restored with `git checkout --`
- [x] Docs updated where the behaviour is documented (the `snapshot` usage line)
- [x] No AI trace
