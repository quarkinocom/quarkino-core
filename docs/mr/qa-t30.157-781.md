# T30.157 — Recurring exports: a standing instruction that discloses unattended

Closes #781.

Six routes, `test/endpoint/admin/export-schedules.test.ts` with 17 tests, and six scenario documents.

## Where the work is, and where it deliberately is not

`test/integration/export-schedules.test.ts` is 872 lines and owns everything about the **firing** —
the claim-by-insert, the kill switch, the reporting-timezone arithmetic, the disable-rather-than-narrow
rules, the preset that cannot reach back into a schedule, the retry behaviour when the far end is
down. **Six of this bundle's eleven criteria are properties of a sweep, and a sweep is not reachable
from a request.** They are credited in the scenario documents, criterion by criterion, with the test
that proves each — so nobody writes them a second time.

That file also has an `the endpoints` block. The list narrowing, the 404 for an exporter the caller
may not run, the absence of a re-point route, the runs read, the guest matrix and the audited reason
are already asserted over HTTP and are not repeated.

## 🔴 The gap: AC 10's first half has never been tested, and a comment says it has

AC 10 asks that a schedule naming a destination in **another organisation** be a 404 at creation. The
service is right and says so at `schedule.service.ts:239` — _"`getExportDestination` answers 404 rather
than 403 for another organisation's id"_.

The suite's case for it builds an operator who may run the exporter and holds nothing over
destinations. That takes the **permission** branch and asserts a **403**. Its own comment reads:

> _"A second operator who may run the export but holds nothing over destinations: the id is real, and
> it is still a 404."_

A description of the organisation branch beside an assertion about the permission branch. Both are
correct behaviour; only one of them was tested, and the comment reads as if both were.

`S3` asserts them **against each other** — cross-organisation is 404, no-destination-grant is 403, and
the two differ — because a single scenario cannot say the surface does not collapse them. Its
non-vacuity half reads the foreign destination successfully as its own owner.

## 🔴 And the boundary was unguarded by anything at all

The claim "this scenario covers something nothing else covers" is worth only as much as the
measurement behind it, so I took it three ways. The sabotage removes only the **organisation**
narrowing on `getExportDestination` — `"all_orgs"` in place of the actor's scope — leaving the
permission check untouched, so it isolates the tenant boundary from the grant.

| Tree                   | Suites run                                   | Result                     |
| ---------------------- | -------------------------------------------- | -------------------------- |
| `origin/main`          | the two export integration suites            | **54 passed, nothing red** |
| this branch            | those two plus the schedule endpoint file    | 1 red — `S3`, alone        |
| the #780 branch (!213) | those two plus the destination endpoint file | 1 red — its `S11`, alone   |

The first row is the finding. **Before this cluster, removing the organisation narrowing from the
destination read reddened nothing in the repository** — an administrator could read, edit and delete
another tenant's export destination, and point a nightly file at their bucket, and the suite would
have stayed green. The behaviour was correct; nothing was checking that it stayed correct.

Two branches now cover it at the two entry points that reach it: the destination read (!213's `S11`)
and the schedule create (`S3` here). They are not duplicates — they are the same predicate reached
through two callers, and before today neither had a witness.

## The rest is the status-class matrix

|              |                                                                                                                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `S2`         | eleven malformed fields, each 400 naming the field — including `dayOfMonth: 31`, capped at 28 because a schedule set for the 31st silently skips February                                                                            |
| `S7`         | the 404 **identity** across three reasons — invented id, another organisation, an exporter withheld — compared as bodies, not as status codes                                                                                        |
| `S8`         | a stopped schedule carries `disabledAt` and `disabledReason` on the surface; the destination is a label and a kind, never an endpoint or a credential shape                                                                          |
| `S9`         | disable and re-enable round-trip, with the stored firing set to 2020 first so "recomputed from now" is distinguishable from "left alone"                                                                                             |
| `S10`        | five plausible edits refused by the body schema, **including a re-point smuggled in beside a legitimate `isEnabled`** — a body that validated one property and ignored the rest passes a scenario that sends the forbidden one alone |
| `S11`        | deletion takes the firing history with it, and a second delete is a 404                                                                                                                                                              |
| `S12`        | the runs list, newest first, its exact nine-key descriptor, no URL of any kind, and a FAILED run that leaves the schedule enabled                                                                                                    |
| `S13`        | the runs of a schedule this caller may not read are a 404, not an empty list                                                                                                                                                         |
| `S16`, `S17` | the list narrows to the caller's exporters and to their organisation, with the foreign row proved to exist                                                                                                                           |

## The third querystring case, written down

Lane 4's note is that `?locale=` is injected into every querystring schema that does not declare one,
so it is never evidence of a missing guard. **These six routes are a third case: they declare no
querystring schema at all**, so nothing validates the query and an unknown key is accepted for a
reason that has nothing to do with the locale rule.

`S15` asserts all three — `?locale=fa`, `?bogus=1` and `?page=2` accepted on two routes — and then
asserts the **body** is closed, so the scenario says something about the query string rather than about
the surface being unvalidated. Written down because a scenario author who expects `?bogus=1` to be a
400 here would file a defect against correct behaviour.

## Sabotage log

Five patches, each at an anchor asserted to appear exactly once, each restored with
`git checkout -- <path>`.

| #   | Patch                                                                                   | Scenario | Result |
| --- | --------------------------------------------------------------------------------------- | -------- | ------ |
| 1   | the destination read loses its **organisation** narrowing, keeping the permission check | `S3`     | ✅ red |
| 2   | the personal-columns reason guard never fires                                           | `S4`     | ✅ red |
| 3   | the 409 stops naming the schedule it collided with                                      | `S5`     | ✅ red |
| 4   | the kill switch stops refusing creations                                                | `S6`     | ✅ red |
| 5   | the exporter-withheld 404 gets a different message key                                  | `S7`     | ✅ red |

Sabotage 4 is worth a line. The obvious anchor — the `isFeatureEnabled(SCHEDULED_EXPORTS_FEATURE)`
predicate — **appears three times**, in the create, the sweep and the firing. The uniqueness assertion
refused it, which is exactly the §4q failure it exists to prevent: patching the sweep's copy would have
left `S6` green and read as "the test does not catch this". Re-anchored on the function.

## Files

| File                                                   |                                                |
| ------------------------------------------------------ | ---------------------------------------------- |
| `test/endpoint/admin/export-schedules.test.ts`         | 17 tests                                       |
| `docs/endpoints/scenarios/admin-export-schedules/*.md` | six documents, 5 + 8 + 6 + 4 + 3 + 5 scenarios |

No source file is touched. `gen:inventory` was run only to prove the front-matter parses and was
reverted; it fills all six rows.

## Defects

**None filed.** The product is correct on every criterion. The finding is a **dead claim in the test
suite** — a comment describing a branch its own assertion does not reach — and the repair is the
scenario that covers it, which is on this branch. I have not edited the integration file's comment:
it is another bundle's file and the sentence is true of the behaviour, just not of that test.

## Checks

```
npm run typecheck                       four tsconfigs, clean
npx vitest run test/endpoint/admin       91 files, 2066 passed, 82 skipped
npx vitest run test/endpoint/_meta/      21 files, 146 tests passed
```

Run in sequence, never overlapping.

No benchmark — `perf: pending`, per the lane rules.
