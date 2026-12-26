---
id: POST /admin/bulk/{resource}
auth: admin
feature: per-action (the action declares its own)
test: test/endpoint/admin/bulk.test.ts
dependsOn:
  - GET /admin/bulk/{resource}/actions
settings: []
i18n: n/a
notes: "The summary audit row names the records it touched — `requested`, `processed`, `succeeded`, `failed`, `applied`, `failures` and, when ids repeat, `duplicates` (#947, repaired in W7.25). AC 3's 'does not half-apply' contradicts the route's own documented partial-success semantics."
---

# POST /admin/bulk/{resource} — running an action across ids

- **Auth:** admin (per-resource capability, plus the action's own) · **Feature:** per action
- **Test:** `test/endpoint/admin/bulk.test.ts`

## Already covered elsewhere

`test/integration/admin-bulk.test.ts` (M21 T21.5) proves a whole batch succeeding, partial success
with a bad id, the 403 without the resource or action capability, the 400s for an unknown resource,
an unknown action, empty ids and an over-cap batch, id de-duplication, `dryRun` validating without
mutating, the summary audit row's existence, the suppressed per-order customer email on a bulk
advance, the action listing, and the step-up wall. Referenced, not repeated.

## A note on AC 3's wording

> A bulk action is all-or-nothing per the documented semantics: a payload with one invalid id does
> not half-apply, and the result reports per-id outcomes.

The documented semantics are the opposite of "all-or-nothing", deliberately. The route's own summary
reads _"Run a bulk action across ids (partial-success, per-record results)"_, and the M21 suite
asserts exactly that. The criterion's own escape clause is "per the documented semantics", so partial
success is the contract, and the scenarios here assert it rather than contradict it.

The one place all-or-nothing does hold is the **over-cap** batch: S7 asserts a 251-id request is
refused whole rather than truncated to the first 200 and half-applied.

## The audit row names the records it touched (#947 — repaired in W7.25)

The row used to carry three counts and no ids, justified by a comment:

```ts
// One summary audit for the batch (each record was audited by its delegate).
```

The parenthesis was not true. No bulk handler calls `recordAudit` — all nine delegate to services —
and the services do not audit either. In this codebase the per-record row is written by the
**controller**, and the bulk path does not go through one. Three leads closed, two of them in a
batch, left a log that could attribute exactly one.

The row now carries `requested`, `processed`, `succeeded`, `failed`, `applied` (the ids that
changed), `failures` (`{id, error}` for the ids that did not) and, only when ids repeat,
`duplicates`. The ids go in the summary rather than a row per record: `MAX_BULK_IDS` is 200, so a
batch is one row either way, and a row per record would multiply the audit table by the batch size
for the heaviest write the API has. The full trade and the auditor sign-off are in
`docs/milestones/wave7-api-contract.md` §12.25.

A failed row of the RESPONSE carries `errorKey` beside `error` when the delegate refused with a
keyed error (M81 T81.20): `error` is the English default and names no rule, and a panel that has to
tell "you do not outrank this operator" from "this is the last administrator" cannot do it from a
sentence. It is the key the single-record route answers with, asserted for the `users` actions in
`test/endpoint/admin/admin-users-privileged.test.ts`.

S1 keeps the comparison in the test rather than only in the issue. The same state change, applied to
three leads:

| path                                   | audit                                                          |
| -------------------------------------- | -------------------------------------------------------------- |
| `PATCH /admin/submissions/{id}/status` | `submission.status_change`, `targetId` = the submission        |
| `POST /admin/bulk/submissions` (2 ids) | `bulk.submissions.set_status`, `applied` = both submission ids |

A batch still has no single `targetId` — it has no one subject — but both paths now name their
subjects, which is the question an audit log is kept for.

S1b takes the case the counts could not describe: four ids, three change and one fails. `applied`
and `failures` name the two sets, so "3 succeeded, 1 failed" is no longer the whole record, and a
failure carries its reason. S1c takes the case the counts actively mis-told — a duplicated id is
deduplicated **before** the loop, so it is skipped rather than failed and `processed` silently
disagreed with what the operator submitted. `requested`, `processed` and `duplicates` now tell one
story.

S2 asserts the response and the row agree on the per-id outcomes. Both are derived from one list, so
they cannot disagree — asserted rather than assumed, because two producers of one fact is how they
start to.

What the row still does not record is what the values were **before**. That is #907's subject on the
single-record path and it is no better here; it is said at the call site rather than left to be
discovered.

The asymmetry the issue also reported is unchanged and outside this repair:
`POST /admin/entries/{id}/publish` writes no audit row at all while the bulk equivalent writes the
summary, so for entries the bulk path audits _more_. Choosing a shape for the two to share would be
deciding what every action records — a bigger decision than this issue, taken sideways.

`test/endpoint/_meta/audit-rows-are-attributable.test.ts` holds the line: an audit row either carries
a `targetId` or declares, at the call, the metadata field that names its subjects. Its header states
its own bound — it reads source, so it sees the field written and not populated. The scenarios here
cover that half.

## The feature gate, both halves

S3 and the listing document's S1 are a pair. An action declares a feature — `submissions` declares
`forms` — and switching the module off must take its bulk actions with it, or the one endpoint that
mutates many rows at once outlives the module's own gate. Both the run and the listing are asserted
so the two predicates stay in step.

Read but **not measured**, and recorded here rather than filed: the two predicates are not the same
expression. The run uses `!(await isFeatureEnabled(def.feature))` and the listing uses
`states[def.feature] !== false`. They differ for an _unregistered_ key — the listing would keep such
an action and the run would refuse it — but reaching that needs a bulk action naming a feature the
registry does not declare, which is a code-level mistake and not something an API caller can cause.

## A dry run leaves no trace, and says what would fail

S4: M21 proves a dry run does not mutate. It does not assert that a dry run writes no audit row, and
a validation pass recorded as an action is a log reporting work nobody did.

F-296: a rehearsal runs each action's `check`, the read half of `run` that calls the same guards, and
answers `succeeded`, `failed` and a `results` row per id with the `error` and `errorKey` the real run
gives. It judges each id alone, so a refusal decided under a lock or caused by an earlier id of the
same batch (the second of two administrators) only shows in the real run.

## Scenarios

| #   | Class        | Expect                                                                 |
| --- | ------------ | ---------------------------------------------------------------------- |
| S1  | happy 🔴     | 200 — the same change is attributable one at a time AND in bulk (#947) |
| S1b | happy 🔴     | 200 — four ids, three changed and one did not, each named (#947)       |
| S1c | happy 🔴     | 200 — an id sent twice is recorded as sent twice (#947)                |
| S2  | happy 🔴     | 200 — the response and the log agree on the per-id outcomes (#947)     |
| S3  | feature-gate | 4xx — a batch whose feature is off, nothing moved                      |
| S4  | happy        | 200 — a dry run writes no rows and no audit                            |
| S5  | forbidden    | 403 — without the resource capability, nothing moves                   |
| S6  | validation   | 400 — an action this resource does not declare                         |
| S7  | validation   | 400 — over the cap, refused whole rather than truncated                |
| S8  | unauth       | 401 — no cookie, nothing moves                                         |

## A fault's own text stays in the log (#7: F-083)

A record that fails because the code refused it (an `AppError`) keeps its own sentence and key in
`results`. Anything else, a database driver's error included, is a fault: its text is logged and
never returned or stored. The row says `"Something went wrong."` with `errorKey:
"INTERNAL_SERVER_ERROR"`, in the response and in the batch's audit row alike.

| Scenario                                      | Expected                                                                                                                                 | Test                    |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| one id faults, one is unknown, one is applied | 200; the fault's row is generic, the unknown id keeps its key; no driver text in the body or the audit row; the faulted record unchanged | `bulk.test.ts` 🔴 F-083 |

## A selection of orders is never refunded in one press (#348)

`orders:advance` offered every state of the workflow. The cancel moves were guarded by a confirmation a
batch cannot give; `refund` had no guard, so one wrong choice sent the money of every order picked back
at its gateway. Held by `test/integration/admin-bulk.test.ts`.

| #   | Given / When                                                                 | Then                                                                            | Class      |
| --- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------- |
| R1  | 🔴 two paid orders, `status: refunded`, rehearsed and for real               | not among the offered values; 400 `order.refund_one_at_a_time`; both still paid | validation |
| R2  | 🔴 a move of the shop's own, to a state that is not "refunded", that refunds | the row fails with that key, rehearsed and for real; the order still paid       | conflict   |
