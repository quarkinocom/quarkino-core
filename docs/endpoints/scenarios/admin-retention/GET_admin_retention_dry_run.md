---
id: GET /admin/retention/dry-run
auth: admin
feature: "—"
test: test/endpoint/admin/retention-dry-run.test.ts
dependsOn:
  - GET /admin/retention/
  - POST /admin/auth/login
settings:
  - notifications_inbox_retention_days
  - security_log_retention_days
i18n: per-locale
notes: "A dry-run that reassures somebody about a delete which behaves differently is worse than no dry-run at all."
perf:
  notBenchable: "a count and a bounded findMany per purgeable model — a bench would measure the model count and the fixture volume, neither of which is a property of the endpoint"
---

# GET /admin/retention/dry-run — what the next sweep would take

It is the instance's: an operator acting for one organisation is 403 `organization.instance_only` (#222), covered by
`test/endpoint/_meta/instance-writes.test.ts`.

A scheduled delete loop ran over production data with no way to ask what it would take. This endpoint
is the answer to that, and the thing it exists to guarantee is not the shape of its response: it is that
its numbers come from **the same predicate the delete uses**. `purgeWhere` has two callers,
`runPurgeJob` passes it to `deleteMany` and `retentionDryRun` passes it to `count`, and there is
deliberately no second definition of "purgeable" for the report to be computed from.

That is the whole design, and it is why the reassurance is worth anything. A dry-run computed
independently would be worse than no dry-run at all, because the reassurance is the thing an operator
acts on.

## 🔴 This endpoint arrived with a test, and the test was invisible

`test/endpoint/admin/retention-dry-run.test.ts` existed before this bundle and is good: it covers the
gate, the counts, the bounded sample, the bytes-level disclosure check, the gap list, the
null-versus-zero distinction, the negotiated locale and the writes-nothing claim.

It showed in the matrix as **untested**, because no scenario document named it in `test:` — the
generator ticks that box from the document and nothing else. The file was doing its job and the
programme could not see it. Nothing about the file was wrong; this document is what was missing.

Its describe title has been given the free-text half the convention asks for. `conventions.test.ts`
splits on an em dash and the bare `GET /admin/retention/dry-run` parsed correctly by accident — the
whole title happened to be a valid endpoint id. A title that is right for a reason the author did not
choose is one rename away from being wrong.

## A cascading child is predicted as what its own job will find (#1044)

AC6 asks that the dry-run's count for a job equals what running that job then deletes, per job. Until
#1044 it did not, for three of the twenty-seven.

`NotificationAttempt`, `NotificationTrackingEvent` and `NotificationDigestItem` cascade from
`NotificationDelivery` (and the digest item from `NotificationDigestWindow` too), and those parents are
swept ahead of them. One overdue delivery with three overdue attempts under it, measured before the fix:

|                                                       |     |
| ----------------------------------------------------- | --- |
| dry-run predicted `notification_attempts`             | 3   |
| `runAllPurgeJobs` deleted for `notification_attempts` | 0   |

The rows went — the cascade took them — so the total was right; the per-job attribution was not, and
that is the number an operator compares against the audit trail. The `retention.gap.cascades`
disclaimer promised the error could only run the other way.

**Now.** Each job declares the earlier jobs whose cascades reach its table (`cascadesFrom`, held to
`schema.prisma` in both directions by `retention-registry.test.ts`, and refused at boot unless the
parent is swept first). A row's `count` is its own predicate minus what those cascades take — what its
`deleteMany` will actually find — and the rows the cascades take are reported beside it as `cascaded`,
with `cascadedBy` naming the jobs. `totalRows` is the sum of both, so nothing is counted twice and a
fresh child under an overdue parent, which the cascade takes although its own window has not passed,
is counted at all. The disclaimer is narrowed to what it is still true of: a cascade into a table with
no purge of its own.

The service-level equality test seeded only `LoginAttempt` and `NotFoundPath`, neither of which
cascades, which is why it passed over the defect. It now has a sibling seeded with a cascade that
separates every wrong answer from the right one — including a multi-parent row and a fresh child under
an overdue parent.

## 🔴 What this document does NOT re-assert

The registry's own suite is 700 lines and it tests the rules better than HTTP can, because it can call
the guard with jobs that do not exist and read the arguments a delegate was called with. The per-job
equality, the boundary row sitting exactly on the cutoff, the clamp, the sample bound, and the fact that
the personal columns are never SELECTED are all asserted there.

The endpoint layer owes three things the service layer cannot see, and those are what the new scenarios
below cover: that the route serves one instant rather than re-reading the clock per row, that the
response schema serves what the service computed and nothing more, and that the failure of the pair in
§ the cascade above is visible through HTTP.

## Scenarios

| #   | Given / When                                                                                   | Then                                                                                                                                                                       | Class          |
| --- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| S1  | a guest                                                                                        | 401, from `onRequest`, ahead of anything else                                                                                                                              | unauth         |
| S2  | a signed-in customer                                                                           | 403                                                                                                                                                                        | forbidden      |
| S3  | an operator without `settings:manage`                                                          | 403 in the standard envelope                                                                                                                                               | forbidden      |
| S4  | an operator, with one overdue `LoginAttempt`                                                   | 200; the row names its job, its count, its cutoff, and a sample holding that row's id                                                                                      | happy          |
| S5  | an operator, on a clean instance                                                               | 200; the claimed model reports count 0 and reason null, and no model reports a null job                                                                                    | happy          |
| S6  | an operator, with an overdue row carrying a sentinel address, IP and user agent                | 200; none of the three sentinels appears anywhere in the response **bytes**                                                                                                | pii            |
| S7  | an operator                                                                                    | 200; `notCovered` names the export files, the count-bounded tables and the cascades, each with resolved prose rather than a bare key                                       | contract       |
| S8  | the same operator asking with `accept-language: fa`                                            | 200 with `content-language: fa`, and the gap titles differ from the English ones in the bytes                                                                              | locale         |
| S9  | an operator, with an overdue row present                                                       | 200; the row is still there and no `retention.purge` audit row was written                                                                                                 | round-trip     |
| S10 | an operator                                                                                    | 200; every row's `cutoff` is exactly `runAt` minus its `windowDays` — one instant for the whole report, not one clock read per row                                         | boundary       |
| S11 | an operator                                                                                    | 200; the rows carrying a `reason` are exactly the rows with a null job — which is none, so the route's `resolveMessage` on a reason key is unreachable and says so         | contract       |
| S12 | an operator calling it past the deployment ceiling                                             | 429 in the standard envelope                                                                                                                                               | ratelimit      |
| S13 | an operator, with one overdue delivery and three overdue attempts under it, then the sweep run | 200; `notification_attempts` is `count: 0, cascaded: 3, cascadedBy: [notification_deliveries]`, `totalRows` 4, and every job's count equals what the sweep records (#1044) | 🔴 correctness |

**Not applicable.** `validation` — no body, no query, no path parameter; the route declares no request
schema. `notfound` — it takes no identifier. `conflict` — it is a read. `ownership` — the report is
instance-wide and there is no second actor's data to reach. `feature-gate` — the capability is what
gates it.

**`list`, partially.** `rows` is a top-level array, deliberately unpaginated for the same reason its
sibling's is: its length is the number of age-purgeable models in the schema. What this endpoint does
have that the report does not is a bound _inside_ a row — `sample` is capped at twenty with
`sampleTruncated` beside it — and that is a disclosure bound rather than a pagination one. The existing
test covers it.

## What the sharp ones are sharp about

**S10 is the only scenario that can see the single-instant guarantee.** `retentionDryRun` takes `now`
as a parameter precisely so the dry-run and the purge can be asked about one moment, and the service
test asserts that by passing the same `Date` to both. Through HTTP nobody passes anything — the route
calls `retentionDryRun()` bare — so the only evidence that one instant was used is the arithmetic
between `runAt` and each row's `cutoff`. If the implementation ever read the clock per row, every row
would still look plausible on its own and only the subtraction would disagree.

**S11 was written wrong and the sabotage caught it.** The intended claim was that the route resolves
`reasonKey` into prose, so a mapping that forgot to translate would put a catalog key on an operator
report. Serving `row.reasonKey` raw leaves the file **green** — because `reasonKey` is set on exactly
one branch, the purgeable model with no job, and #735 made that branch unreachable. The test was
asserting about code that cannot run.

It now asserts the thing that is true and load-bearing instead: the rows carrying a reason and the rows
with a null job are the same set. Both halves change together the day a model arrives without a job,
and the failure message says to restore the original assertion at that moment. Same shape as the
report's S6 one document over, and the same reason.

The general lesson is the one this repository keeps relearning: a sabotage that leaves a guard green is
not always a missing guard. Sometimes it is a guard pointed at a branch nothing reaches.

**S6 is on the bytes, and the existing test says why.** The claim is that the personal data did not
reach the operator, and no assertion about the shape of the parsed object can make it. The narrower
claim — that the address and user agent are never read out of the database at all, so they cannot reach
process memory, a query log or the text of an error — is invisible in any response and is asserted at
the service layer against the arguments the delegate was called with.
