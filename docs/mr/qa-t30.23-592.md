# T30.23 — Customer cases: lifecycle & tracking

Endpoint QA for the six endpoints of issue #592 — opening, reading, editing and submitting a case,
and the public tracking lookup.

`docs/endpoints/scenarios/cases/*.md` (six) · `test/endpoint/cases/cases.test.ts` — 39 scenarios.

There was no endpoint-level coverage of this surface: the issue's "Current state" said all six were
reached only from elsewhere in the suite, and that was right. The end-to-end walk is
`test/integration/me-cases.test.ts` and `case-e2e.test.ts`, referenced from the documents rather
than repeated.

## 🔴 AC 4 — the public tracker has no serialisation net on its timeline

`caseTrackSchema` declares `timeline: { items: { type: "object", additionalProperties: true } }`, so
Fastify strips **nothing** from a timeline entry. A `CaseEvent` row carries `note` — free text an
officer wrote about an applicant — plus `actorId`, `fromStatus` and a `metadata` bag.

The only thing between an operator's assessment and an unauthenticated page is the explicit
three-field map in `trackCase`. That is a good pattern and it currently holds; it is also one
`...e` away from publishing it. So the leak assertion is written over the **whole serialised body**,
with an event deliberately seeded carrying a note, an officer's id and a risk score, plus an exact
key-set assertion on the body and on a timeline entry so that growing the map turns a test red.

`expectNoPii` cannot carry this alone: its list is credential material, and none of a note, an
officer's id or a risk score is on it.

**Three ways to be refused are one answer.** A wrong code, a right code with the wrong address, and
a case whose type does not enable guest tracking are all 404 and all **byte-identical**. Each
distinction would be a different oracle. The scenarios compare bodies, because all three already
agree on the status.

**It is a POST that writes nothing**, because the two secrets must not travel in a URL. A tracker
that appended a "viewed" event would be a public endpoint mutating a row for somebody who proved
only that they hold two strings, so the round-trip scenario reads the case and its event count
before and after.

## 🔴 AC 1 — the edit gate is `submittedAt`, not the status list

The criterion says _"editing is allowed only in the documented pre-submission statuses"_. The
implementation does not read the status list at all — it checks `row.submittedAt`. The two agree for
every case that only moves forward, which is every case this API can produce. They part company when
an operator moves a case **backwards**, to a "needs more information" status: `submittedAt` stays
stamped, the case stays uneditable, and the customer cannot answer the question they were asked.

Recorded rather than filed: it is a product decision, not this bundle's to make, and the current
behaviour is asserted so that changing it is deliberate.

The half of AC 1 that can fail quietly is the second one — _"and keeps its persisted values"_. A 409
that had already written would satisfy every status-code assertion and lose the submitted answers.

## 🔴 AC 2 — the emphasis is on "rather than re-firing it"

A second submission must be rejected **and notify nothing**. The scenario clears the notification
mock after the first submission, so what is asserted is that the second call fired nothing at all,
wrote no second `submitted` event, and did not move `submittedAt`. A one-way transition that
re-notified would mail the customer and the ops desk again about a case nothing happened to, and on
an ops desk that is how a queue learns to ignore its own alerts.

## The statuses are data, and the tests prove it rather than assume it

Every fixture declares its own `statuses`, `initialStatus` and `transitions`, and the assertions
read the status back as configured. A test written against a literal `"draft"` would keep passing on
the day somebody replaced the config lookup with an enum, which is the regression the design exists
to prevent.

## The six sabotages

Each anchor was asserted present **and unique** before being written, and restored with
`git checkout -- <path>`; `git status --porcelain src/` was empty after every one.

| #   | What was broken                           | What went red                                    |
| --- | ----------------------------------------- | ------------------------------------------------ |
| 1   | the public timeline spreads the event row | the AC 4 leak scenario                           |
| 2   | a wrong address gets its own message      | the byte-identical refusal scenario              |
| 3   | `guestTracking` is no longer required     | the private-type scenario                        |
| 4   | a submitted case may be edited again      | AC 1's second half                               |
| 5   | a second submission is allowed            | AC 2's "does not re-fire"                        |
| 6   | `findCaseForUser` drops the `userId`      | all three AC 3 scenarios — read, edit and submit |

## Counts

```
npm run typecheck                    4 tsconfigs, clean
npx vitest run test/endpoint/cases   1 file, 39 passed
npx vitest run test/endpoint/_meta/ 21 files, 146 passed
```

Six scenario documents, 39 scenarios, all six endpoints ☑ scen · ☑ tests · ☑ green, and every write
endpoint ☑ round-trip — including the tracker, whose round-trip is that it writes **nothing**.
`npm run gen:inventory` was run to verify the front-matter parses and its generated artifacts were
reverted.

No `perf` block on any of the six: all are benchable after merge.

**No defect found, and no issue filed.** Two things recorded rather than filed: the edit gate being
`submittedAt` rather than the status list, and the tracker's missing serialisation net — which is
currently held up by an explicit map and is pinned by an exact key-set assertion.
