# T30.101 — Short links, and measuring them without tracking

Closes #653.

Eight endpoints: the public follow and the seven-route admin surface. The bundle's own framing is that
the scenario class here is **enumeration and disclosure** rather than the open-redirect corpus, and that
is where the findings landed.

## What was already there, and what was wrong with it

`test/endpoint/admin/short-links.test.ts` was 811 lines and 43 tests, and it covers the issue's
acceptance criteria 1–8 thoroughly at the behavioural level: the entropy rule both ways, the manual-key
refusal, the byte-identical refusals, the shared evasion corpus, the reserved list asserted against the
real router, the per-day counting, the thousand-clicks-one-row aggregate, the 302, the deleted and
unpublished targets, the QR, and the audit.

**Every test sat under one describe titled `"short links"`.** `_meta/conventions.test.ts` reads a file's
endpoints out of its `describe` titles, splits on an em dash, and `continue`s past a file whose titles do
not parse — so the largest endpoint file in the lane claimed **zero** endpoints, all eight showed as
untested in the inventory, and the round-trip rule that applies to a file naming a write endpoint never
applied to it. Exactly the shape `admin-links/GET_admin_links_checks.md` records for the link-check
suite next door, in the same file group, found by another bundle.

The fix is in the titles: the describes this bundle adds name the endpoints, which makes the whole file
legible to the registry. The existing 43 tests are untouched.

## Eight scenario documents

`docs/endpoints/scenarios/short-links/GET_s_key.md` and seven under
`docs/endpoints/scenarios/admin-links/`. 86 scenarios: 12 / 10 / 14 / 7 / 15 / 8 / 10 / 10.

## Defects found

| Issue | Sev    | What                                                                                                                                                                                                                                                                                                                             |
| ----- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #1006 | medium | An operator acting in one organisation can read, list, edit and **DELETE** another organisation's short links. The create deliberately reports another tenant's entry as MISSING so as not to confirm it exists; the list then returns that same entry id, its operator's name and its note. The DELETE is a cross-tenant write. |
| #1009 | medium | `PATCH` answers 200 and **discards the new target** when `targetType` is omitted. `resolveTarget({ ...row, ...input })` makes the row's kind always win, so `{ targetUrl }` on an entry link and `{ targetEntryId }` on a URL link both succeed and change nothing.                                                              |
| #1007 | low    | The entropy re-check on `PATCH` is `visibility === "private" && row.isManual`, so it misses the GENERATED key — which is the case its own comment describes. A 7-character key repointed at a draft keeps its 7 characters.                                                                                                      |
| #1011 | low    | The click series has an inclusive `to`, so adjacent windows both contain the boundary day and double-count; and `total` is the lifetime figure in a windowed response, so an empty month reports 15 clicks. The list endpoint on the same resource publishes the opposite (half-open) convention.                                |
| #1008 | low    | The short-link search is case-sensitive against keys that are lower-case by construction, so a code typed off a printed box in capitals finds nothing at all.                                                                                                                                                                    |
| #1016 | medium | A path parameter in a `dependsOn` flow sequence still breaks `gen:inventory`, and nothing in a lane's own fast check can catch it.                                                                                                                                                                                               |

Nothing was fixed to make a test pass. Every one of the five product findings is asserted **as it
behaves today**, in a scenario named after its issue, so the day the behaviour changes the test says so.
No scenario is skipped.

## One cross-lane touch, named deliberately

Three `admin-orders` scenario documents from the merged order-desk bundle carry
`dependsOn: [PUT /admin/orders/drafts/{id}/shipping]` — a brace opens a YAML flow mapping, so the front
matter does not parse and `gen:inventory` refuses all 749 endpoints. This branch quotes the three
entries, because the generator has to run before this bundle can check its own eight documents. Same
shape as #979, fixed twelve hours earlier by `63c36b4a`, whose sweep was correct when it was written; the
order-desk merge landed three more after it. #1016 asks for the guard that would have made it the
author's failure rather than the next lane's.

## The tests

`test/endpoint/admin/short-links.test.ts` — **43 kept, 63 appended, 106 total.** Eight new describes
titled `METHOD /path — text`, nested inside the existing suite the way `link-check.test.ts` nests its
own, so the registry now reads all eight endpoints out of the file and the round-trip rule applies to it
for the first time.

The rate-limit scenario needed its own app. This file sets `RATE_LIMIT_MAX = "100000"` at module scope,
because the evasion corpus drives ~35 requests in one test and the whole file shares one bucket per
address — so an endpoint-level 429 asserted through `app` would be asserted against a ceiling the file
itself moved. `@fastify/env` reads `process.env` at register time, so a second app built inside that one
describe has the real limit, its own store, and no effect on the outer one. The 101st follow from one
address is refused.

## Sabotage

Every 🔴 scenario was proved able to fail. Nine sabotages, each applied at an anchor asserted unique and
restored with `git checkout -- <path>`:

| Sabotage                                                  | Scenario          | Result |
| --------------------------------------------------------- | ----------------- | ------ |
| the resolver stops reading `enabled`                      | PATCH S1          | red    |
| `resolveTarget` drops the organisation narrowing          | POST S12          | red    |
| the public key bound raised to 640                        | `/s/{key}` S8     | red    |
| `collectNotFound` removed from the not-found handler      | `/s/{key}` S12    | red    |
| the search made case-insensitive                          | list S6 (#1008)   | red    |
| the target inference prefers the supplied `targetUrl`     | PATCH S4 (#1009)  | red    |
| the target inference prefers the supplied `targetEntryId` | PATCH S5 (#1009)  | red    |
| the entropy re-check loses `&& row.isManual`              | PATCH S9 (#1007)  | red    |
| the click window becomes half-open (`lte` → `lt`)         | clicks S4 (#1011) | red    |
| `shortLinkClickSeries` stops checking the link exists     | clicks S9         | red    |

Two of those are worth more than their row.

**#1009 needs two sabotages, and that is the argument for the fix.** Repairing the inference one way
reddens S5 and leaves S4 green; the other way reddens S4 and leaves S5 green. After
`{ ...row, ...input }` both target fields are populated, so nothing in the request still says which one
the operator meant — inference cannot be made correct here, and refusing the ambiguous patch with a 422
is the fix that can be. The pair of scenarios is what shows that.

**🔴 A sabotage run can report GREEN because the filter matched nothing.** `vitest -t` compiles its
argument to a regular expression, and four of these scenario titles end in `(#1008)`-style references.
The parentheses became a capture group, the pattern stopped matching the literal title, vitest ran zero
tests and exited 0 — which the harness read as "the test did not notice", the exact false negative the
lane contract warns about. Caught by re-reading the run counts; the rule that survives is that a
sabotage run must assert it executed the test, not only that it exited non-zero.

## The fast check

```
npm run typecheck                           4 tsconfigs, exit 0
npx vitest run test/endpoint/admin          105 files · 2851 passed | 111 skipped (2962)
npx vitest run test/endpoint/_meta/         21 files · 146 passed
```

`npm run gen:inventory` rewrites all eight rows complete — 12 / 10 / 14 / 7 / 15 / 8 / 10 / 10 scenarios,
`☑ scen · ☑ tests · ☑ green` on each and `☑ rt` on the three writes. The generated files are not
committed: they are derived, and the coordinator regenerates them after the merge.

Not benchmarked. `perf` stays unset on all eight — concurrent runs measure each other, and the
coordinator benches per area on a quiet machine.
