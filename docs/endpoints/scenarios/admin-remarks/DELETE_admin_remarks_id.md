---
id: DELETE /admin/remarks/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/remarks.test.ts
dependsOn:
  - POST /admin/remarks/{targetType}/{targetId}
settings: []
i18n: n/a
notes: "Only the author — and the note takes every answer under it with it, in one transaction, audited with the count."
---

# DELETE /admin/remarks/{id} — taking back one's own note

A hard delete, and the same author-only rule as the edit: a colleague who can read the note is refused 403. Withdrawing what you said is yours to do and nobody else's.

## The replies go with it, at any depth

Deleting a note deletes every answer under it, whoever wrote them, in one transaction (before this,
the answers survived pointing at a parent that no longer existed). The walk is level by level from
the note on its own record, so another thread on the same record is untouched; deleting an answer
deletes the answers under that answer and leaves the note above it. The audit row `remark.delete`
carries the record and `answersDeleted`, a count and never the words.

## Scenarios

| #   | Given / When                                                               | Then                                                                                                   | Class              |
| --- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------ |
| S1  | the author's own note                                                      | 204; the row is gone and the record's list is empty                                                    | happy · round-trip |
| S2  | another operator holding the same capability                               | 403; the row survives (AC4)                                                                            | 🔒 ownership       |
| S3  | a root with answers under it, by two operators, three levels deep, deleted | 204; every answer is gone, another thread on the record stays, and one `remark.delete` row counts them | edge · round-trip  |
| S4  | an id that never existed                                                   | 404                                                                                                    | notfound           |
| S5  | a guest                                                                    | 401                                                                                                    | unauth             |
| S6  | a note on a record the caller may not reach                                | 404 before the author check                                                                            | security           |

**Not applicable.** `validation` — the only input is a path id. `conflict` — a second delete is S4
rather than a conflict, because the row is gone and there is nothing to collide with. `list`,
`locale`, `pii` — a 204 carries nothing. `feature-gate`, `ratelimit` — the target's capability,
at the shared tier.

## What the sharp one is sharp about

**S2 asserts the row survived, and S1 asserts the list as well as the row.** The two halves catch
different mistakes: `expectGone` catches a delete that did not happen, and re-reading the record's
list catches one that happened without the read noticing — a soft-delete column added later, say, that
the list forgot to filter on. This is a hard delete today and the second assertion is what would say so
if it stopped being one.
