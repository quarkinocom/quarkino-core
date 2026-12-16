---
id: PATCH /admin/export-schedules/{id}
auth: admin
feature: scheduled_exports
test: test/endpoint/admin/export-schedules.test.ts
dependsOn:
  - GET /admin/export-schedules/{id}
settings: []
i18n: n/a
notes: "One property, and the absence of every other one is the design — changing what a standing disclosure sends is a NEW standing disclosure."
---

# PATCH /admin/export-schedules/{id} — scenarios

- **Auth:** admin holding the exporter's own grant · **Test:** `test/endpoint/admin/export-schedules.test.ts`

## The smallest body in the bundle, and that is the feature

`isEnabled`, and nothing else. Everything a schedule delivers — the exporter, the filters, the columns,
the destination — was resolved once under its creator's authority, and re-opening any of it would mean
re-resolving all of it against whoever happens to be editing. So changing what a standing disclosure
sends is a delete and a create, which is also what makes the signature and the audit trail say what
actually happened.

`S10` asserts that as an **absence over five plausible edits**: a new destination, a wider column set,
a different exporter, a different cadence, and a re-point smuggled in beside a legitimate
`isEnabled`. Each is refused by the body schema, and the row is read back afterwards to show none of
them landed. The last one matters most: a body that validated `isEnabled` and ignored the rest would
pass a scenario that only sent the forbidden property on its own.

## Coming back on is not the same as never having stopped

Switching a schedule back on **recomputes its next firing from now**, so one that was off for a week
does not fire seven times when it returns. `S9` sets the stored firing to 2020 before enabling, which
is what makes "recomputed" distinguishable from "left alone" — with a near-future value both look the
same.

| #   | Given / When                                                  | Then                                                        | Class      |
| --- | ------------------------------------------------------------- | ----------------------------------------------------------- | ---------- |
| S9  | off, then on, with the stored firing long past                | 200 both; the row follows; the next firing is in the future | round-trip |
| S10 | a destination, columns, exporter, cadence, and a smuggled one | 400 each; the row unchanged on all four fields              | validation |
| S10 | an empty body                                                 | 400 — `isEnabled` is required rather than defaulted         | validation |
| S14 | no credential                                                 | 401, and the schedule is still enabled afterwards           | unauth     |

**Not applicable:** `happy` in its own row — `S9` is the happy path in both directions. `notfound` —
shares `S7`'s answer on the read, and the same guard runs here. `conflict` — nothing here can collide.
`forbidden`, `locale`, `list`, `ratelimit`, `pii` as for the create.

**Perf:** pending — the coordinator benches per area after merge.
