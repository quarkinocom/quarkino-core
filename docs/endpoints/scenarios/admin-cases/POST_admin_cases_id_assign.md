---
id: POST /admin/cases/{id}/assign
auth: admin
feature: cases
test: test/endpoint/admin/cases-and-documents.test.ts
dependsOn:
  - GET /admin/cases/{id}
settings: []
i18n: n/a
notes: "AC3. The current assignee is a column and the history is the timeline — a single column cannot hold both, and the criterion is satisfied by the second."
---

# POST /admin/cases/{id}/assign — scenarios

- **Auth:** admin · **Permission:** `cases.process` · **Feature:** `cases`
- **Depends on:** `GET /admin/cases/{id}`
- **Test:** `test/endpoint/admin/cases-and-documents.test.ts`

## An assignee must be able to do the job

`assigneeId` must name an admin who can manage cases; anyone else is a `400`, not a 404 and not a
silent no-op. Assigning work to an account that cannot open it is the kind of mistake that stays
invisible until a deadline, so refusing at the write is right.
`test/integration/admin-cases.test.ts` owns that case as _"rejects an assignee who can't manage cases
(400)"_; this document asserts the round trip and the history around it.

## `null` is unassign, and it is a value rather than an omission

The body is `{assigneeId: string | null}`. `null` clears the assignment — distinguishable from not
sending the field, which is not a thing this endpoint accepts. One meaning per shape.

## AC3, and where the history actually lives

`Case.assignedToId` is one column, so a re-assignment overwrites it. The history the criterion asks for
is the timeline: one `assigned` event per assignment, kept for ever. S3 asserts both halves together —
the column follows the latest and the timeline keeps the count — because either alone is consistent
with the wrong implementation.

## Not applicable

- **conflict** — assigning the same officer twice is the same state.
- **ownership** — any case admin may assign any case (#946); there is no "my cases only" rule to test.
- **ratelimit**, **list**, **locale** — no limiter, not a collection, nothing translatable.

## Scenarios

| #   | Given / When                                                                                                   | Then                                                                              | Class                  |
| --- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------- |
| S1  | An officer who can manage cases                                                                                | 200; `assignedToId` persists and the list's `assignedToId` filter finds it        | `happy` · `round-trip` |
| S2  | `{assigneeId: null}`                                                                                           | 200; the column clears and the filter no longer matches                           | `happy` · `round-trip` |
| S3  | 🔴 Assign, then re-assign to a second officer (AC3)                                                            | the column is the second officer and the timeline holds **two** `assigned` events | `round-trip`           |
| S4  | An admin who cannot manage cases, or manages those of another organisation only; then an id that names no user | 400 each; the case's assignment is unchanged                                      | `validation`           |
| S5  | No `assigneeId` at all; then an undeclared property                                                            | 400 `REQUEST_VALIDATION`; unchanged                                               | `validation`           |
| S6  | A case id that names nothing                                                                                   | 404 in the envelope, not 500                                                      | `notfound`             |
| S7  | The `cases` feature disabled                                                                                   | 404                                                                               | `feature-gate`         |
| S8  | No cookie, then a garbage token                                                                                | 401 both; unchanged                                                               | `unauth`               |
| S9  | An admin holding `content:manage` only                                                                         | 403; unchanged                                                                    | `forbidden`            |
