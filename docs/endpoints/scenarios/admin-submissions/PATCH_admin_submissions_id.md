---
id: PATCH /admin/submissions/{id}
auth: admin
feature: forms
test: test/endpoint/admin/submissions.test.ts
dependsOn:
  - GET /admin/submissions/{id}
settings: []
i18n: n/a
notes: "The read flag only. Orthogonal to the pipeline status, and unlike the status change it writes no audit row."
---

# PATCH /admin/submissions/{id} — the read flag

- **Auth:** admin (`submissions.edit` ← `submissions:manage`) · **Feature:** `forms`
- **Test:** `test/endpoint/admin/submissions.test.ts`

## Two state machines on one row, and they must not touch

`isRead` and `status` are documented as orthogonal: `updateSubmissionStatus` "never touches
`isRead`", and this endpoint never touches `status`. They are easy to conflate in a single update
statement, and conflating them would mean an operator opening a lead silently advancing it in the
pipeline — or worse, re-opening a closed one by reading it.

S2 is the assertion that keeps them apart, and it is written on a submission that is already
`IN_PROGRESS` so the two values differ from their defaults. Setting the flag on a `NEW` row would
pass whether or not the status were being overwritten, because `NEW` is what the overwrite would
write.

## Both directions, in one scenario

S1 marks read and then marks unread, asserting the row after each. A write that only ever sets `true`
satisfies a one-way assertion and leaves an operator no way to undo a misclick — which is the whole
reason this is a flag with a body rather than a `POST .../read`.

## It writes no audit row, and that is a decision worth seeing

The status change beside it records an `AuditLog` entry naming the acting admin. This does not.
Reading a lead is not an act anybody needs to answer for, and auditing every inbox open would bury
the transitions that matter under noise. Recorded here because the asymmetry looks like an omission
until it is written down, and because it is the reason S5, S6 and S7 assert only the row.

## Scoping

`markSubmissionRead` takes the organisation and loads through the scoped read before writing, so
another tenant's lead is a 404 (S7) rather than a silent flag flip on a row the caller cannot see.

## Not applicable

`conflict` — no unique-keyed write. `ownership` — the axis is the organisation. `list` — not a
collection. `locale` — nothing translatable. `ratelimit` — none on the route.

| #   | Given / When                                   | Then                                                                 | Class              |
| --- | ---------------------------------------------- | -------------------------------------------------------------------- | ------------------ |
| S1  | `isRead: true`, then `isRead: false`           | 200 each time, and the row holds the new value after each            | happy · round-trip |
| S2  | The flag is set on an `IN_PROGRESS` submission | 200; `isRead` changes and `status` is still `IN_PROGRESS`            | round-trip         |
| S3  | An empty body                                  | 400 `REQUEST_VALIDATION` naming `isRead`                             | validation         |
| S4  | An id matching nothing                         | 404 `NOT_FOUND`                                                      | notfound           |
| S5  | No credentials, then a garbage token           | 401 for both, no `error.details` anonymously, and the flag unchanged | unauth             |
| S6  | An admin without the capability                | 403, and the flag unchanged                                          | forbidden          |
| S7  | Another organisation's submission              | 404, and its flag unchanged                                          | forbidden          |
