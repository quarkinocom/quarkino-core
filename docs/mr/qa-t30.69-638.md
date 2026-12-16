# T30.69 — Support sessions: acting as a user

Endpoint QA for the three endpoints of issue #638 — starting a support session, starting a
read-only one, and stopping either.

**This bundle found no defect, and that is the honest result.** All eight of its acceptance
criteria were already met, and met well, by five suites written against M34 T34.1 and M64 T64.1:
`impersonation-start-stop.test.ts`, `impersonation-session.test.ts`, `impersonation-audit.test.ts`,
`impersonation-denylist.test.ts` and `read-only-impersonation.test.ts`. Nothing here duplicates any
of it. The three scenario documents map every criterion to the file and block that proves it.

## 🔴 What the bundle did find: fifty tests the registry could not see

All five files are titled by acceptance criterion, and `_meta/conventions.test.ts` reads a file's
endpoints out of its `describe` titles by splitting on an em dash. Roughly fifty tests registered as
covering **nothing**, and this bundle's generated "Current state" counted all three endpoints as
already reached by a test under `test/endpoint/` — which was true of the files and false of the
registry. The appended endpoint-shaped block is what puts them in it.

That is the same finding as T30.17's, on a different surface. It is not a property of these
particular files; it is what happens to any suite organised by criterion, which is most of the good
ones.

## The gaps the endpoint-shaped block filled

**🔴 Every rank refusal in the suite was asserted against the writing door only.**
`POST /admin/users/{id}/impersonate/readonly` is a separate registration with a separate grant. Both
call one `startImpersonation` today, but a shared implementation is not a shared test: _"it is the
safe visit"_ is exactly the wording under which somebody later argues the rank guard is unnecessary
here, and every existing test would stay green. The guard is now re-asserted on that door — a peer
at equal rank, an account above, the install tier at operator rank 200, and the stale step-up
answered with the challenge rather than a flat refusal.

**The two doors must answer an unknown subject identically**, status and error code, or the pair is
an oracle: the caller learns from the disagreement what neither answer was meant to tell them.

**An operator cannot impersonate themselves.** Equal rank, and the one target every operator can
always name — the boundary case of AC 2. A session resolving as yourself while attributed as a
support visit would be a way to write your own acts into somebody else's column.

**A support session cannot start another.** Chained visits would launder the trail: the second row
would name the subject of the first as the operator. It is refused because the whole admin surface
is — the general guard doing a specific job — and it is now pinned where somebody looking for
_this_ refusal would look, with the audit count asserted so the attempt leaves no row.

**🔴 Three sources have to agree about when a visit ends**: the answer the client counts down from,
the token that actually stops working, and the row a reviewer reads afterwards. Any two agreeing is
not enough. A client whose countdown outlives the token strands an operator mid-task; a row that
disagrees with the token misdescribes how long somebody had access to an account.

**Stopping twice is a 401, not the tidier-sounding 409.** The token is dead before the
"this is not a support session" check can run, and the honest answer to a caller holding a dead
credential is that it is dead.

## The four sabotages

Each anchor was asserted present **and unique** before being written, and restored with
`git checkout -- <path>`; `git status --porcelain src/` was empty after every one.

| #   | What was broken                                                 | What went red                                                                           |
| --- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 1   | `assertMayImpersonate` is not called                            | two criterion tests **and** the three new rank scenarios, including both read-only ones |
| 2   | the read-only route loses its step-up guard                     | **only** the new S4 — no existing test covers that door's wall                          |
| 3   | `stopImpersonations` reports success without writing the marker | the criterion test and the new token-is-dead round-trip                                 |
| 4   | the audit row records an end a minute after the token's         | both new three-sources scenarios, on both doors                                         |

Number 2 is the argument for this bundle existing: the read-only door's step-up wall was
load-bearing and untested, and removing it turned exactly one test red — one written today.

## Counts

```
npm run typecheck                   4 tsconfigs, clean
npx vitest run test/endpoint/auth  15 files, 161 passed
npx vitest run test/endpoint/admin 56 files, 892 passed
npx vitest run test/endpoint/_meta 21 files, 146 passed
```

Three scenario documents, 19 new scenarios, all three endpoints ☑ scen · ☑ tests · ☑ green ·
☑ round-trip. `npm run gen:inventory` was run to verify the front-matter parses and its three
generated artifacts were reverted — the coordinator regenerates them after the merge.

No `perf` block on any of the three: all are benchable after merge, though a bench of a start needs
a fresh step-up per iteration.

**No defect found, and no issue filed.** Reported as such rather than padded.
