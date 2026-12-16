---
id: GET /admin/i18n/bulk-translate/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/bulk-translate.test.ts
dependsOn:
  - POST /admin/i18n/bulk-translate/
settings: []
i18n: n/a
notes: "Status is DERIVED from the child jobs at read time, so a stored status cannot drift; the frozen estimate and the actual `usageUnits` sit side by side on one row."
---

# GET /admin/i18n/bulk-translate/{id} — scenarios

- **Auth:** admin (`content.*.view` ← `content:manage`)
- **Test:** `test/endpoint/admin/bulk-translate.test.ts`

## Two numbers, and neither overwrites the other

This is the one place the quoted figure and the real one can be compared: `estimatedUnits` /
`estimatedCostMinor` are frozen on the run at start, and `usageUnits` is summed from the children
**at read time**. Before any child runs it is `0` beside a non-zero estimate, which is the correct
and slightly alarming-looking answer: nothing has been bought yet. After they run it is the actual.
A handler that wrote the actual over the estimate, or recomputed the estimate on read, would destroy
the only comparison an operator has in a system with no spend ceiling.

## The status is derived, so `QUEUED` never arrives

`readBulkTranslationRun` computes the status from the children every time: `RUNNING` while any child
is `QUEUED` or `RUNNING`, and otherwise `statusFor(completed, total)` — `COMPLETED`, `PARTIAL` or
`FAILED`. The run row stores no status at all, which is why it cannot drift from the truth below it.

Two consequences worth writing down:

- **A freshly started run reads `RUNNING`, not `QUEUED`**, even though every child is queued and the
  response enum declares `QUEUED`. The enum is the single job's vocabulary, shared; through this
  endpoint `QUEUED` is unreachable. S1 asserts `RUNNING` for exactly this reason — a client that
  waits for a state the endpoint cannot produce waits forever.
- **`PARTIAL` is a first-class resting state.** One entry failing leaves the others' sisters
  standing, so "some of it exists" is the true answer at the top and not an error. S2 moves two
  children to different terminal states in the database and reads the run to prove the derivation,
  rather than trusting a status that was written once.

## A foreign run is a 404, because the estimate is a spend record

A run carries what an organisation was told it would spend. `whereForOrg` narrows the lookup, so
another tenant's run id answers exactly as a made-up id does — same status, same code. The existing
`answers another tenant's run and a made-up id identically, with 404` test owns that pair; S5 adds
the shape that is not cuid-like at all, which must be the same 404 and never a 500 out of the id
parser.

## Scenarios

| #   | Given / When                                                | Then                                                                                                                                                                     | Class      |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | A run started a moment ago, its two children still queued   | 200 `status: "RUNNING"` (not `QUEUED`), `counts {total: 2, pending: 2, completed: 0, partial: 0, failed: 0}`, `usageUnits: 0`, both children listed with their entry ids | happy      |
| S2  | One child set `COMPLETED` with 40 units, the other `FAILED` | 200 `status: "PARTIAL"`, counts `{completed: 1, failed: 1, pending: 0}`, `usageUnits: 40` — and the frozen estimate is unchanged                                         | happy      |
| S3  | Both children `COMPLETED`                                   | 200 `status: "COMPLETED"`; the status came from the children, the run row still stores none                                                                              | round-trip |
| S4  | A run whose `skipped` column names two entries              | 200; `skipped` round-trips through the JSON column with both `entryId` and the `already_translated` reason                                                               | round-trip |
| S5  | An id that is not cuid-shaped                               | 404 in the standard envelope, never a 500                                                                                                                                | notfound   |
| S6  | No cookie; a garbage token; a signed-in customer            | 401, 401, 403                                                                                                                                                            | unauth     |
| S7  | An admin whose role does not hold `content:manage`          | 403                                                                                                                                                                      | forbidden  |
| S8  | The body of a successful read, serialised                   | No `requestedById`, no actor email, no entry title or translated text — ids and figures only                                                                             | pii        |

**Not applicable.** `validation` — the only input is a path parameter, and anything unparseable is
S5's 404. `conflict` / `round-trip` for a write — this endpoint writes nothing. `list` — the run is
one object; its `jobs` array is bounded by the selection ceiling the start enforced, which is why it
carries no pagination envelope. `ownership` — tenancy is the owner boundary here and it is the 404
above; a run has an organisation, not a user. `locale` — no translatable text in the response.
`feature-gate`, `ratelimit` — none declared; this sits at the deployment ceiling for reads.
