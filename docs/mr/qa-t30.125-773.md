# T30.125 — Scheduled report delivery: a standing disclosure with a clock on it

Closes #773

Endpoint QA for the seven report-schedule routes (M43 T43.3c). Every other admin surface answers _may
this operator do this now_; this one answers _may this still be happening in six months_, and its
failure mode is silent — a correctly-shaped file with the right figures in it, arriving for somebody who
should no longer receive it.

## What was already covered, and what this adds

`test/integration/report-schedules.test.ts` is 705 lines over **every** acceptance criterion at the
service level: the column-level absence of a stored grant, the disable on a creator's demotion, the
recipient refused when their own access narrows, the firing that reaches nobody keeping its cadence, the
sweep's insert-claim under concurrency, the duplicate refusal, the export link bound to its recipient,
the reporting-timezone arithmetic, and the 404-not-403 rule. None of it is repeated here — the scenario
documents reference it.

**There was no endpoint test at all.** So this bundle is the HTTP surface: seven routes, the statuses,
the strict bodies, the page envelopes, the round trips, and the three different ways this surface refuses
the same lack of authority.

## The three answers, and why all three are right

The routes declare **no permission of their own** — the gate is per report, and a route-level guard can
only name one, so an operator allowed to schedule the stock report would first have to be handed the
shop's revenue. The enforcement is one layer in, and the consequence is visible:

| Endpoint    | An operator who may run no reports gets                        |
| ----------- | -------------------------------------------------------------- |
| `GET /`     | **200** with an empty list — a list refuses by showing nothing |
| `POST /`    | **403** — a write gets an actionable refusal                   |
| `GET /{id}` | **404** — its existence is not theirs to learn                 |

Each is asserted, because the empty 200 is exactly what a future tidy-up would "fix" into a 403 that
tells a caller schedules exist.

## 🔴 Every 404 pair is asserted twice, on purpose

Another organisation's schedule and a report the caller may not run both answer 404, so **a single test
proves whichever branch it happened to reach**. The neighbouring export-schedule bundle (T30.157) found
exactly that: a case commented as the cross-organisation check whose fixture exercised the permission
branch. So each pair here is built separately — same organisation with a missing grant, then the same
grant in another organisation — and the sabotage log below shows the two branches reddening **different**
sets of tests, which is the only real proof that neither can pass for the other.

## Findings

| Issue                       | Sev | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#998](../../../issues/998) | low | **The create tells a real report key from an invented one.** `assertWritable` resolves the report before checking the permission, so a key the caller may not use is 403 while an unknown key is 404 — and `GET /admin/reports` publishes only the reports a caller may run, so the pair recovers the withheld ones a guess at a time. Every **read** on this surface deliberately answers 404 for the same information. A write's actionable refusal is a real argument, which is why it is filed as a decision rather than patched. |
| [#999](../../../issues/999) | low | **`dayOfWeek` and `dayOfMonth` publish a validation that does not exist.** Both say "Required for … and refused otherwise"; the controller **defaults** the relevant one and **nulls** the other. A WEEKLY schedule created without `dayOfWeek` fires on Mondays and nobody asked for Monday. The nulling is defensible and the response shows what was stored; the description is the defect, and a generated client will validate bodies the API accepts.                                                                           |

## Tests

`test/endpoint/admin/report-schedules.test.ts` — **new, 53 tests**, seven describes, none skipped.

Two fixture decisions worth recording:

- **Actors are minted with exactly one capability** (`asAdminWithCapability(app, ["orders:manage"])`),
  never `asAdmin(app, [cap])`. The report gate is a _permission_ — `orders.report`, `users.report` — and
  `asAdmin` resolves to the least-privileged **system** role granting the capability, which for
  `users:manage` is a super-admin holding everything. That actor can run every report, and every
  "may not run this report" scenario built on it would have been inert.
- **The two rows the endpoint cannot produce are written directly**: a schedule in another organisation,
  and one whose report has left the registry (#737). Going through HTTP for the second is impossible by
  construction, which is the point of the fix it tests.

## Scenario documents

`docs/endpoints/scenarios/admin-report-schedules/` — seven new documents (64 counted scenarios: 12 / 9 / 8 / 9 / 9 / 8 / 9).

## Sabotage log

Twelve sabotages, eleven red. Each at an anchor asserted unique, restored with `git checkout -- <path>`.

| #   | Sabotage                                                  | Result                                                                                         |
| --- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 1   | `requireOwnSchedule` stops checking the report permission | 4 red — the permission-branch tests, and **not** the cross-organisation one                    |
| 2   | `requireOwnSchedule` stops checking the organisation      | 5 red — the organisation-branch tests, and **not** the permission-only one                     |
| 3   | The list stops filtering by runnable report               | 3 red — the mixed list, the powerless operator's empty 200, and #737's creator-only visibility |
| 4   | The edit keeps the old `nextRunAt`                        | `re-arms the firing` red — same timestamp before and after                                     |
| 5   | The edit skips `assertWritable`                           | `runs the creation gates again` red — 200 where the report gate must answer 403                |
| 6   | The signature includes the schedule's NAME                | `duplicate audience in any order` red — a renamed duplicate was accepted                       |
| 7   | The signature stops sorting the recipients                | same test red — the same audience in another order became a second schedule                    |
| 8   | The recipient permission check is skipped                 | `recipient who may not run the report` red — 201 for an outsider                               |
| 9   | Switching ON falls back to the creator like switching off | `never back ON` red — a firing armed for a report that does not exist                          |
| 10  | The runs history is fetched unbounded                     | `caps the history at fifty` red — 60 rows                                                      |
| 11  | The DTO publishes a permission snapshot                   | **green** — the response schema strips it                                                      |
| 12  | …and `scheduleSchema` declares it                         | red — `permissionSnapshot` on the wire                                                         |

🔴 **1 and 2 are the pair that matters.** They redden disjoint sets, which is what distinguishes "the
404 has two reasons and both are tested" from "the 404 is tested once and the comment claims the other
reason".

🔴 **11 and 12 are one experiment**, the third bundle in a row where an absence is held by two layers —
the mapper and `additionalProperties: false`. The claim here is the sharpest of the three: a stored
permission snapshot is _the_ defect this surface exists to avoid, so the scenario asserts it over the
table's columns **and** over the raw body, and the body half needs both layers broken before it speaks.

## Fast check

```
npm run typecheck                                        4 tsconfigs, clean
npx vitest run test/endpoint/admin                       102 files · 2602 passed · 103 skipped · 0 failed (412s)
npx vitest run test/endpoint/_meta                        21 files ·  146 passed
npx vitest run test/endpoint/admin/report-schedules        1 file  ·   53 passed
```

No benchmark: `perf` is absent from all seven documents, so the coordinator benches the area after
merge on a quiet machine.

## The inventory rows

`npm run gen:inventory` names none of the seven and returns **12 / 9 / 8 / 9 / 9 / 8 / 9 scenarios**,
`☑ scen · ☑ tests · ☑ green`, with the round-trip box ticked on the four writes and `— rt` on the three
reads. Every generated artefact was restored with `git checkout --`, so this branch carries none.
