---
id: POST /ugc/{id}/report
auth: user
feature: "—"
test: test/endpoint/ugc/ugc-actions.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}/comments
settings:
  - ugc_report_threshold
i18n: refusals are message keys
notes: "The reporter is never named on any read a member can reach; the count that hides them is itself hidden."
perf:
  notBenchable: "rate-limited — 20 in ten minutes per caller; a load test measures the limiter"
---

# POST /ugc/{id}/report — scenarios

- **Auth:** user — reporting is attributable by design, which is what makes one-per-reporter possible
- **Test:** `test/endpoint/ugc/ugc-actions.test.ts`

## AC 2 — one report per reporter, and the reporter is nobody's business

The uniqueness is a database constraint, not a read-then-write: `addReport` attempts the insert and
reads `P2002` as "already reported". So the duplicate path is proved by the **row count** and by the
post's cached `reportCount`, not by the 409 alone — a handler that caught the constraint and then
recounted incorrectly would still answer 409.

The second half of the criterion is the one that needs a real fixture. Reporting is signed-in, so a
reporter exists and can be named; the scenarios report as one account and then read every surface a
member can reach — the public comment list, the public review list, and the author's own
`GET /me/ugc/` — asserting the reporter's id, address and reason appear in none of them. `reportCount`
is absent from those DTOs too, and that matters more than it looks: a visible count would let an
author watch reports arrive and infer who is reading their post.

## Crossing the threshold changes the post, and that is observable

At `ugc_report_threshold` reports the post is auto-held: status back to `PENDING`, a moderation note,
and one ops alert. From the outside this looks exactly like a post that was never approved — it
simply leaves the public listing — which is the intended shape and also the reason the scenario
asserts the **row's** status and note rather than inferring the hold from the absence.

## You can report a post the public cannot see

`reportPost` refuses only a missing or soft-deleted post; unlike reacting, it does not require
`APPROVED` and non-private. So a pending post can be reported by anyone who knows its id. Pinned
rather than filed: an author whose post is held can be shown it, a moderator's link is a legitimate
way to arrive, and the id is not otherwise discoverable. Recorded so that a future tightening is a
decision.

## The budget belongs to the account, not the address

An authenticated route keys its limiter bucket by the verified actor id, falling back to the address
only for a caller who has none. So twenty-one reports from twenty-one accounts behind one office
address are not limited, and twenty-one from one account are. That is the right behaviour — the
alternative punishes a shared connection — and it is invisible to a scenario that bursts from one
address without noticing whose session each call carried. The first version of S11 did exactly that
and never saw a 429.

## Scenarios

| #   | Given / When                                                         | Then                                                                                                              | Class      |
| --- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | A member reports somebody else's approved post with a reason         | 201 `{ reported: true }`; one row carrying the reason                                                             | happy      |
| S2  | 🔴 The same member reports the same post again (AC2)                 | 409; still **one** row, and `reportCount` still 1                                                                 | conflict   |
| S3  | A **different input**: an empty reason, from a second account        | 201, stored as `"unspecified"` — a report is not refused for having no words                                      | happy      |
| S4  | A member reports their **own** post                                  | 400, and no row                                                                                                   | validation |
| S5  | 🔴 After a report, every member-reachable read (AC2)                 | the public comment list, the public review list and the author's own list name neither the reporter nor the count | pii        |
| S6  | 🔴 The threshold is reached                                          | the row is `PENDING` with a moderation note, it leaves the public listing, and ops is alerted once                | round-trip |
| S7  | A reason of 501 characters                                           | 400 `REQUEST_VALIDATION` naming `reason`                                                                          | validation |
| S8  | No credentials, then a garbage token                                 | 401                                                                                                               | unauth     |
| S9  | An unknown id, then a soft-deleted post                              | 404 in the standard envelope, twice                                                                               | notfound   |
| S10 | 🔴 A **pending** post, reported                                      | 201 — reporting does not require public visibility, unlike reacting; pinned                                       | happy      |
| S11 | 🔴 Twenty-one reports by **one account** inside the window           | 429 — and twenty-one accounts on one address are **not** limited, because the bucket keys on the verified actor   | ratelimit  |
| S12 | 🔴 The post is approved, then reported to the threshold again (#341) | held again, and ops is told again: the second mail has a key of its own                                           | happy      |

**Not applicable:** `forbidden` — no capability beyond a session; the "not your own post" rule is a
domain rule and answers 400. `ownership` — a report is filed **about** somebody else's row by
design, and the rule that constrains it is one-per-reporter (S2). `list`, `locale`, `feature-gate`.
