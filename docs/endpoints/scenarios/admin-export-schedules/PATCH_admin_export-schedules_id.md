---
id: PATCH /admin/export-schedules/{id}
auth: admin
feature: scheduled_exports
test: test/endpoint/admin/export-schedules.test.ts
dependsOn:
  - GET /admin/export-schedules/{id}
settings: []
i18n: n/a
notes: "Two properties, and the absence of every other one is the design: changing what a standing disclosure sends is a NEW standing disclosure. Where it goes may change, with the rights creating it there takes (#349)."
---

# PATCH /admin/export-schedules/{id} — scenarios

- **Auth:** admin holding the exporter's own grant · **Test:** `test/endpoint/admin/export-schedules.test.ts`

## What may change, and what may not

`isEnabled` and `destinationId`, one or both, and nothing else. What a schedule delivers (the exporter,
the filters, the columns) was resolved once under its creator's authority, and re-opening any of it
would mean re-resolving all of it against whoever happens to be editing. So changing what a standing
disclosure sends is a delete and a create. `S10` asserts that as an **absence over plausible edits**,
one of them smuggled in beside a legitimate `isEnabled`, and reads the row back.

Where it goes may change (#349): a destination in use cannot be deleted, and without a move the only way
out was to delete and rebuild every schedule. The move asks what creating the schedule there asks, and
leaves an `export_schedule.retarget` row in the audit log.

## Coming back on is not the same as never having stopped

Switching a schedule back on **recomputes its next firing from now**, so one that was off for a week
does not fire seven times when it returns. `S9` sets the stored firing to 2020 before enabling, which
is what makes "recomputed" distinguishable from "left alone" — with a near-future value both look the
same.

| #    | Given / When                                                                  | Then                                                                          | Class      |
| ---- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------- |
| S9   | off, then on, with the stored firing long past                                | 200 both; the row follows; the next firing is in the future                   | round-trip |
| S9b  | stopped by the system, read in two languages                                  | `disabledReasonKey` with its params, the text in the reader's language        | happy      |
| S10  | columns, exporter, cadence, and a smuggled one                                | 400 each; the row unchanged                                                   | validation |
| S10  | an empty body                                                                 | 400: one of the two is required                                               | validation |
| S10b | another destination                                                           | 200, the rest kept, one audit row; 409 where the same file already goes there | round-trip |
| S10c | a destination out of reach, or an editor without the right to create it there | refused; the row unchanged                                                    | forbidden  |
| S14  | no credential                                                                 | 401, and the schedule is still enabled afterwards                             | unauth     |

**Not applicable:** `happy` in its own row — `S9` is the happy path in both directions. `notfound` —
shares `S7`'s answer on the read, and the same guard runs here.
`locale`, `list`, `ratelimit`, `pii` as for the create.

**Perf:** pending — the coordinator benches per area after merge.
