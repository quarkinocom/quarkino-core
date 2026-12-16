---
id: DELETE /admin/remarks/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/remarks.test.ts
dependsOn:
  - POST /admin/remarks/{targetType}/{targetId}
settings: []
i18n: n/a
notes: "Only the author — and a deleted root leaves its replies behind, pointing at an id that is gone."
---

# DELETE /admin/remarks/{id} — taking back one's own note

A hard delete, and the same author-only rule as the edit: a colleague who can read the note is refused 403. Withdrawing what you said is yours to do and nobody else's.

## The replies survive, and nothing on the surface says so

Deleting a root does not touch its replies. Each one keeps a `parentId` and a `threadRootId` naming
a row that no longer exists, so:

- the record's list still shows them, which is right — a colleague's answer is not the author's to
  withdraw;
- the thread read for the old root id answers 404, because the root is gone, and the orphaned replies
  become reachable only through the record list.

That is arguably the correct behaviour and it is certainly the defensible one. What it is not is
**stated** anywhere — no comment, no schema note, no cascade declaring the choice. So S3 records it as
observed rather than asserting it as a design, and the scenario is written so that a future decision to
cascade or to tombstone changes the test deliberately rather than by accident.

## Scenarios

| #   | Given / When                                 | Then                                                                                                                         | Class              |
| --- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | the author's own note                        | 204; the row is gone and the record's list is empty                                                                          | happy · round-trip |
| S2  | another operator holding the same capability | 403; the row survives (AC4)                                                                                                  | 🔒 ownership       |
| S3  | a root with a reply under it, deleted        | 204; the reply survives with a `parentId` and a `threadRootId` naming a row that is gone, and the record list still shows it | edge               |
| S4  | an id that never existed                     | 404                                                                                                                          | notfound           |
| S5  | a guest                                      | 401                                                                                                                          | unauth             |
| S6  | a note on a record the caller may not reach  | 404 before the author check                                                                                                  | security           |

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
