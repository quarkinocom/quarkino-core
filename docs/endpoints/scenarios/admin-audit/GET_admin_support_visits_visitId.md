---
id: GET /admin/support-visits/{visitId}
auth: admin
feature: "—"
test: test/endpoint/admin/support-visits.test.ts
dependsOn:
  - GET /admin/support-visits/
settings: []
i18n: n/a
notes: "The visit's own rows, oldest first. An act outside a visit carries no visit id, so it is not in the range at all."
---

# GET /admin/support-visits/{visitId} — scenarios

- **Auth:** admin · **Permission:** `audit.view` (expanded from the `audit:read` capability)
- **Test:** `test/endpoint/admin/support-visits.test.ts`

## Three claims, and the one this endpoint must never make

1. **A visit is the unit.** Two visits by one operator to one customer five minutes apart do not
   merge, because the boundary is the minted id and never a time window. Regrouping the query by
   `impersonatorId` reddens S3 and nothing else — which is the shape a "simplification" would take.
2. **An act outside a visit cannot appear**, and the reason is structural rather than a filter: a row
   taken outside a visit carries no visit id, so it is not in the range the query reads. The sabotage
   that proves S4 has to _add_ an `OR` on the operator, because there is no filter to remove.
3. **An empty list means no action was recorded.** Not that nothing happened. The payload says so.

The third is the one a test can most easily be written to miss, because the natural assertion —
`actions` is empty — is true under both readings.

## Whose visit it is

A visit belongs to the organisation its start was filed in, and is reached by the audit log's rule: the
root organisation, and `audit.view` held across organisations, open every visit. Anybody else's is the
404 of an unknown id. Inside the reach a visit is read whole, because its acts are the person's own
requests and carry no operator's organisation. Proved in
`test/endpoint/admin/dashboard-activity-reach.test.ts`.

## The boundary rows are not acts

`impersonation.start` and `impersonation.stop` bound the visit; counting them would make every visit
look like it did two things, and an empty visit look like it did two. Removing the `notIn` clause
reddens five scenarios at once, which is a fair measure of how load-bearing it is.

## Paginated, though a visit is short

The token's TTL bounds a visit, so in practice the acts are one page. It is paginated anyway rather
than exempted: _in practice it is small_ is the argument a brands endpoint shipped with, and it
returned a hundred of a hundred and forty with a 200 and no way to tell. `total` is also the visit's
`actionCount`, so the summary and the list cannot disagree.

## 🔴 The metadata never arrives — issue #949

`actions[].metadata` is `{}` for every act, always. The property is declared as a union `type` array
with no `properties` and no `additionalProperties`, which gives the serialiser nothing to write for an
object. The column holds the review's evidentiary content — which field was changed, which version was
published — and no path that serves it can show it. The same declaration is on the main audit-log
endpoint, measured, with the same result.

🔴 Worth keeping as a shape, because it is the inverse of the leak everyone looks for: a property
declared `{}` passes everything, `additionalProperties: true` passes everything, and a union `type`
array passes **nothing** while looking more explicit than either.

S12 asserts the metadata survives and is `skip`ped against #949. S11 asserts the act's key set, which
is correct either way.

| #   | Given / When                                                   | Then                                                                                                                                          | Class              |
| --- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a visit with three acts and a stop row                         | 200; the acts oldest first; neither boundary row among them; `total` 3 and the summary beside them                                            | happy              |
| S2  | a visit with no acts                                           | `actions: []`, `actionCount: 0`, and `recording.reads: false` with the note                                                                   | happy              |
| S3  | two visits by one operator to one customer, five minutes apart | each shows only its own acts; neither body contains the other's marker                                                                        | happy              |
| S4  | the same operator's ordinary admin work outside any visit      | absent — the row carries no visit id, so it is not in the range                                                                               | ownership          |
| S5  | a visit with 25 acts, `?pageSize=10`                           | 10 then 5; `total` 25; `actionCount` 25                                                                                                       | list               |
| S6  | `?page=0` · `?pageSize=101` · `?sort=-at`                      | 400 each — there is one order for one visit's acts, and no second vocabulary                                                                  | validation         |
| S7  | a visit id nobody started                                      | 404 — an empty document would read as "this visit did nothing"                                                                                | notfound           |
| S8  | rows carrying a visit id whose start row is absent             | 404 — a visit nobody started does not exist                                                                                                   | notfound           |
| S9  | a 65-character visit id                                        | 400 naming `visitId`                                                                                                                          | validation         |
| S10 | `supervision:read` only, then no cookie                        | 403, then 401                                                                                                                                 | forbidden · unauth |
| S11 | any act                                                        | exactly `id`, `action`, `actionLabel`, `actionLabelKey`, `targetType`, `targetId`, `at`, `metadata`; no `impersonatorId`, no `organizationId` | pii                |
| S12 | an act whose metadata names a field change                     | the metadata arrives intact — **skipped, blocked by #949**                                                                                    | happy              |

**Not applicable.** `round-trip` (a read), `conflict`, `feature-gate`, `locale`, `ratelimit`,
`happy` beyond S1–S3 (there is one way to read one visit).

## The absence claims here are two-layer, and the sabotage says so

S10 (on the list) and S11 assert that nothing from the audit row leaks beside the declared fields. Two
things hold that: the summary is built field by field, **and** `supportVisitSchema` declares
`additionalProperties: false`. Neither alone can be broken into a failure — spreading the raw row into
the summary is stripped by the schema, and opening the schema has nothing extra to pass through. It
takes both, which is what sabotage 10 does. That makes the assertion a second floor under the claim
rather than its guard, and worth knowing before somebody deletes one of the two believing a test
covers it.

## Audit — what already covered this

`test/integration/support-visit-review.test.ts` proves the acts in order with target and time, the two
visits not merging, the act outside a visit, the live visit, the empty visit's recording note, the
audit-grant refusal, and the 404. Referenced, not rewritten. Added here: the boundary rows excluded
from the act list, the paging with real meta, the closed querystring, the id length bound, the
start-less visit, the act's key set, and the two skipped scenarios above.
