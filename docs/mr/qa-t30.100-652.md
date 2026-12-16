# T30.100 — The broken-link queue and redirects

Closes #652.

Nine endpoints: the queue an operator works through, the redirects it becomes, and the action that joins
them. The bundle's own framing is that the scenario class is not CRUD — for the collector it is what it
REFUSES to do, and for redirects it is the open-redirect surface.

## What was already there, and what was wrong with it

`redirects.test.ts` (498 lines) and `not-found-collector.test.ts` (375 lines) cover **all eleven
acceptance criteria by name**. The aggregation, the absence of per-visitor columns asserted twice over,
the bounded table and its eviction order, the dismissal that outlives an ordinary row, the 404 that does
not wait for its write proved by holding the write open rather than by timing it, the evasion corpus at
save and at update, the allow-list as a setting, the three-layer status code including a raw INSERT
against the CHECK constraint, the shared normalisation, and the dismissal that rides with the redirect
and does not ride with a refusal.

**None of it was visible to the registry.** The describes are `admin redirects`, `pattern rules`, `the
not-found collector` and `redirect resolution` — real titles, no endpoint in any of them — so
`conventions.test.ts` read zero endpoints out of both files and all nine showed as untested. Third and
fourth instance of the shape in this one area: `link-check.test.ts` had it, `short-links.test.ts` had it
(T30.101), and both of these do.

One gap was real rather than cosmetic: **`GET /admin/links/redirects/{id}` had no test at all.** The
single-row read was never called once in 498 lines.

## Nine scenario documents

87 scenarios: 10 / 7 / 10 / 7 / 12 / 14 / 8 / 12 / 7.

## The tests

- `not-found-collector.test.ts` — **19 kept, 23 appended, 42 total**, three endpoint-titled describes.
- `redirects.test.ts` — **31 kept, 59 appended, 90 total**, six endpoint-titled describes.

Both nested inside the existing suites the way `link-check.test.ts` nests its own, so the registry now
reads all nine endpoints out of the two files and the round-trip rule applies to them for the first time.

## Defects found

| Issue | Sev | What                                                                                                                                                                                                                                                                                                                                                             |
| ----- | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #1023 | low | A dismissal made by turning a broken link into a redirect is audited with `targetType: "redirect"` and a `NotFoundPath` id under it. `GET /admin/audit-logs` filters by target type, so an auditor asking who took a path out of the queue misses the main answer — and the id cannot be followed. The sibling dismiss endpoint files the same action correctly. |

Asserted as it behaves, in a scenario named after the issue. Nothing was fixed to make a test pass and
nothing is skipped.

The lower-cased search in both of these list endpoints is also the evidence that made **#1008** (the
short-link list, filed under T30.101) an omission rather than a design: three sibling lists in one area,
two of which lower-case the term against a lower-cased column and say why.

## Sabotage

Nine sabotages, each at an anchor asserted unique and restored with `git checkout -- <path>`:

| Sabotage                                                          | Scenario      | Result    |
| ----------------------------------------------------------------- | ------------- | --------- |
| the queue listing stops filtering on `dismissedAt`                | dismiss S2    | red       |
| restore clears the flag and not the watermark                     | restore S2    | red       |
| eviction stops putting dismissed rows last                        | list S8       | red       |
| the queue search stops lower-casing the term                      | list S5       | red       |
| the fix-from-queue dismisses before the redirect is made          | from-queue S5 | red       |
| the source stops being the collected path                         | from-queue S6 | red       |
| `checkStatusCode` loses its own check                             | create S7     | red       |
| the update self-loop check made conditional on the supplied field | PATCH S6      | **green** |
| the delete stops busting the resolution cache                     | DELETE S2     | red       |

Two of those are worth more than their row.

**🔴 The uniqueness assert earned its keep again.** `data: { dismissedAt: null, dismissedAtHitCount: null }`
appears **twice** in `not-found.service.ts` — in `restoreNotFoundPath` and in `maybeResurface`. A blind
`replace` would have patched the resurfacing path, left restore untouched, and reported the scenario
passing, which reads exactly like "the test does not catch this". Re-anchored on the following
`recordAudit` block.

**🔴 The one green sabotage is a finding about the layers, not about the test.** The self-loop on update
is guarded twice and either check alone suffices: making the explicit check conditional leaves it green,
disabling `assertNoRedirectLoop`'s first-hop check leaves it green, breaking **both** turns it red. The
walk covers the self-loop from the other end, because a walk starting at the row's own source arrives
there on hop zero. Recorded in the PATCH document: neither check is redundant, but the self-loop case is
covered twice and any tidy-up that removes one should know the other is load-bearing for it.

## The fast check

```
npm run typecheck                           4 tsconfigs, exit 0
npx vitest run test/endpoint/admin          110 files · 3078 passed | 115 skipped (3193)
npx vitest run test/endpoint/_meta/         21 files · 146 passed
```

`npm run gen:inventory` rewrites all nine rows complete — 10 / 7 / 10 / 7 / 12 / 14 / 8 / 12 / 7
scenarios, `☑ scen · ☑ tests · ☑ green` on each and `☑ rt` on the six writes. The generated files are not
committed: they are derived, and the coordinator regenerates them after the merge.

Not benchmarked. `perf` stays unset on all nine — concurrent runs measure each other, and the
coordinator benches per area on a quiet machine.
