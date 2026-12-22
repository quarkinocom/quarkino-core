---
id: DELETE /admin/labels/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/labels.test.ts
dependsOn:
  - POST /admin/labels/
  - PUT /admin/labels/{key}/on/{ownerType}/{ownerId}
settings: []
i18n: n/a
notes: "The marks go with it, and how many is audited — because that count cannot be recovered afterwards."
---

# DELETE /admin/labels/{id} — the label and every mark it made

Deleting a label deletes every assignment of it, by cascade. An assignment pointing at a label that does
not exist is a row nothing can render, so the cascade is right — and it is also irreversible in a way
the operator pressing the button may not have in mind. Somebody deleting a tidy-looking label may be
deleting four hundred marks.

**So the count is audited.** "This deletion removed 412 marks" is the fact somebody will eventually want,
and it is the one fact that cannot be recovered once the rows are gone. It is read before the delete and
written into the audit metadata after it.

## 🔴 The count and the delete are two statements, not one

`deleteLabel` reads `_count.assignments`, then deletes, then audits. An assignment written between the
read and the delete is removed by the cascade and is not in the audited number. The window is small and
the consequence is an audit entry that undercounts, never a row that survives — so this is recorded here
rather than filed. It would become worth fixing the day a bulk apply and a label delete can plausibly
overlap, which is a two-operator scenario the surface does not otherwise have.

## Scenarios

| #   | Given / When                       | Then                                                                                                                                                                                                          | Class              |
| --- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a label carrying two marks         | 204; both assignments gone, and the audit entry carries `operation: "delete"` with `assignmentsRemoved: 2` (the marks of the whole tree, with `childrenRemoved` counting the labels that went with it, F-297) | happy · round-trip |
| S2  | an id that never existed           | 404 in the standard envelope                                                                                                                                                                                  | notfound           |
| S3  | a guest, then a signed-in customer | 401, then 403 — and the label is still there afterwards                                                                                                                                                       | unauth · forbidden |

**Not applicable.** `validation` — the only input is a path id, and an unknown one is S2 rather than a 400. `conflict` — the delete is unconditional; there is no state in which a label refuses to go, which
is a deliberate difference from the stock-reason vocabulary one area over, where a system reason is
refused because checkout names it in code. `ownership` — instance-wide. `list`, `locale`, `pii` — a
204 carries nothing. `feature-gate`, `ratelimit` — the capability is the gate, at the shared tier.

## What the sharp one is sharp about

**S1 reads the audit entry newest-first, and that is not cosmetic.** The create and the delete share a
`targetId` — the label's id — and both are recorded as `label.write`. An unordered `findFirst` returns
whichever row the planner reaches first, so the assertion would intermittently read the CREATE entry,
find no `assignmentsRemoved`, and fail in a way that looks like the audit not being written. The
ordering is what makes the scenario deterministic.
