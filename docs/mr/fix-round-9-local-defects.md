# Nine local defects, one commit each

The eight of round 9's queue that are local, plus one this branch's own gate run found: no migration, no shared gate, no
cross-cutting registry, and nothing that touches the five milestone lanes' ground.
Every one was found by a round-8 lane using the code for its intended purpose and
filed rather than fixed, because a lane changing shared logic mid-round is the
collision the registry protocol exists to stop.

- Branch `fix/round-9-local-defects`, base `420823a4`
- One commit per issue, each carrying its own `Closes` — the reliable execution vector (#699)

---

## Summary

| issue     | what it was                                                                | what it is now                                                                       |
| --------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 🔴 [#742] | the public term page counted and paged over entries the reader may not see | the page cut, the total and the facet badge all come from the public viewer          |
| [#705]    | a quota idempotency check returned another subscription's balance          | the lookup is bounded by the subscription it is a check for                          |
| [#740]    | two concurrent identical uploads 500'd on a unique constraint              | the loser re-reads the winner's row, on all five upload paths                        |
| [#730]    | a taxonomy tree read was unbounded — #431 AC 7, the one criterion unmet    | bounded on the WRITE, at 1000 terms, with the alternatives argued                    |
| [#747]    | three `toAddressDTO`s that failed asymmetrically under typecheck           | one mapper, plus a column-by-column projection guard                                 |
| [#752]    | an unknown `--label` minted a permanent one                                | refused at the point of use, and a drift check for what no script mediates           |
| [#751]    | rendition regeneration re-uploaded every original                          | one parameter, and a test that compares bytes rather than keys                       |
| [#754]    | the Node version was declared twice and enforced nowhere                   | three doors refuse the wrong major, and say what it would otherwise have looked like |
| [#750]    | the term tree's depth shift had no test of its own                         | both signs, asserting `path` and `depth` together                                    |

## What is worth a reviewer's attention

**#742's symptom is not what the title says, and that changed the test.** The rows
were never at risk — `findPublishedEntrySummaries` applies the public visibility
itself. What was computed over the unfiltered set was the `total`, the `skip`/`take`
window and the facet badge, so a page of twenty could return twelve rows above a
total that said twenty, and a page whose whole window was restricted came back
empty. Three symptoms, three cases, because one test stops at its first failing
line and would then have proved only whichever came first.

**#742 also widens what its issue named, deliberately.** `facetCounts` is fixed
alongside `publishedEntryPageForTerms`: both callers are the same public read
service, and fixing only the list would leave a term badge saying 2 above a list
of 1 — a worse answer than either number alone.

**#740 changed twice, both times because something was measured.** The first
version narrowed the catch to a P2002 naming `storage_key` and silently never
matched: under Prisma 7's driver adapter the documented `meta.target` is absent
and the column arrives at `meta.driverAdapterError.cause.constraint.fields`. The
check failed OPEN, back to the 500 it exists to remove. The recovery is now bounded
by the model — `storageKey` is `Asset`'s only unique column besides its primary key
— and a new unit guard fails if that stops being true. Then the concurrency test:
with the recovery removed, three runs failed the document case three times and the
image case once, because the image path awaits `processImage` and sharp's duration
decides the interleaving. Both cases stay; the comment says which one is the proof.

**#752's first run found six strays, not the two the issue named** —
`area::backend`, `area::testing`, `area::tooling`, `status::declined`, `type::debt`,
`type::tech-debt`. Some are labels somebody meant: `area::backend` is on seven open
issues. So the check reports and does not delete, and the decision is left to the
owner. Its suggestion is also deliberately conservative after the first version
answered `type::idea` for `type::debt` and `area::content` for `area::tooling` —
both wrong, and a confident wrong answer is the one a hurried reader takes.

**#751's first test was vacuous and the sabotage said so.** It compared storage
keys, and the pipeline derives a fresh key when it re-uploads, so the original's key
never appeared in the write log either way. It compares bytes now.

## Testing & verification

**Green gate, ten of ten, `TEST_WORKERS=5`, Node 24 — 809 files, 8251 passed, 0 failed.**

That run is also what produced #754. An earlier run of the same gate under Node 22 reported five
failures in request-context, timeline and upload-memory tests that have nothing to do with any
change here; they pass under 24, which is what `.nvmrc` and `engines` declare and what nothing
enforced. The fix is on this branch.

`format:check` was red locally on `tools/project-mcp/knowledge/99-notes.md` — an uncommitted scratch
file this repo never commits, whose committed copy is formatted, so CI never sees it. Formatted
locally so it stops reading as a gate failure.

Every fix was proven by breaking it and watching the right test go red — and in
three cases that is what corrected the fix rather than confirming it (#751's key
comparison, #740's `meta.target`, #752's suggestion). Where a change had two halves,
each was sabotaged separately so the result testified about its own subject: #742's
list clause and facet clause, #750's depth delta and path rewrite, #747's three
projection directions, #730's enforcement and its cap value.

Two ratchets did their own work. #705's exemptions in
`organization-scope-parent-reads` were deleted by the fix, and re-adding them over
the narrowed code fails the suite — an exemption cannot outlive what it excused.
#730's "one short of the cap still accepts one" is what stops a cap set too low
from reading as correct.

## Behavior / compatibility

- The public term page returns fewer entries and a smaller total wherever a
  restricted entry was being counted. That is the fix, and the numbers were wrong
  before.
- `consumeQuota` / `creditQuota` presented another subscription's idempotency key
  now raise instead of returning that subscription's balance — the unique index
  refusing the insert, which is what the column's own schema comment describes.
- Creating the 1001st term in one taxonomy is a 400. No existing taxonomy is near
  it; one somehow already larger keeps working and simply cannot grow.
- `scripts/gitlab/*` refuse an undeclared label. `sync-taxonomy.mjs --check` exits
  non-zero today, on the six pre-existing strays.

## Migrations & ops

None. No schema change, no new dependency, no configuration.

## Security 🔒

**#742 is the one with a disclosure shape**, and it was bounded: the restricted
entries' contents were never returned, only counted and paged over. **#705 was a
cross-subscription read** — allowance, remaining quota and a success — and its
reachability was already recorded as low, since neither function has a call site
under `src/` yet. Both are closed.

## Reviewer guide

Start with `src/repositories/taxonomy/taxonomy.repository.ts` (#742) and
`src/services/media/media.service.ts` (#740) — the two places where the judgement
could be wrong rather than the code. In both, the comment above the change is the
part to read: each records something measured that contradicted the first attempt.

## Refs

Closes #705, #730, #740, #742, #747, #750, #751, #752, #754 — each also declared on its own commit.

## Checklist

- [x] All ACs met
- [x] Green gate: ten of ten — 809 files, 8251 passed, 0 failed
- [x] Every guard proven non-vacuous by sabotage
- [x] No AI trace

[#742]: ../../../-/issues/742
[#705]: ../../../-/issues/705
[#740]: ../../../-/issues/740
[#730]: ../../../-/issues/730
[#747]: ../../../-/issues/747
[#752]: ../../../-/issues/752
[#751]: ../../../-/issues/751
[#750]: ../../../-/issues/750
[#754]: ../../../-/issues/754
