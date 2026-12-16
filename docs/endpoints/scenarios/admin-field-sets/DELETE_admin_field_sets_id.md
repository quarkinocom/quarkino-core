---
id: DELETE /admin/field-sets/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/field-sets.test.ts
dependsOn:
  - POST /admin/field-sets/
settings: []
i18n: the refusal is a keyed message carrying how many owners hold the set
notes: "In use is a 409 naming the count, never a foreign-key error — and a spec key counts as much as a content field."
perf:
  notBenchable: "deleting is not idempotent — after the first request every other one measures the 404"
---

# DELETE /admin/field-sets/{id} — scenarios

- **Auth:** admin · **Permission:** `content_types.destroy` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/field-sets.test.ts`

## In use means a sentence, not a database error

The definitions keep the members they were given. Deleting the set would leave them pointing at
nothing, and pretending the members were hand-written is worse than saying no — so a set anybody holds
is a 409 carrying **how many** owners hold it. A foreign-key error is not something an operator can act
on.

## 🔴 A spec key holds a set exactly as much as a content field does

The guard counts both, and S3 is the scenario for the half that is easy to forget: a set applied only by
a spec key. It passes today, and it is here because narrowing the count to content definitions is a
one-line change that reddens this scenario, the detail's `usedBy`, and the rename — three places that
all read the same counter.

## 🔴 A third holder, which no row names (#1323)

A declared attachment group binds a set by its key, in code: `inventory_item.certificate` is checked
against `certificate_details` (`src/services/media/attachments/groups.ts`). The count used to read the
database alone, so a bound set read as unused, was deleted with a 204, and every certificate upload
was refused with `attachment.field_set_missing` until the next reference-data sync created it again.

The binding is counted now (S6), and the delete is refused with a message of its own (S5): the
`in_use` one tells an operator to unlink the definitions or retire the set, and neither frees a bound
set. Retiring it and re-keying it break the binding the same way, so the edit refuses both (S7), and a
member the group's attachments hold a value under is removed by the rule an entry's value follows
(S8). S6 to S8 are about the read and the edit; they sit here because the subject is one set and one
binding.

| #   | Given / When                                        | Then                                                                       | Class                         |
| --- | --------------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------- |
| S1  | a set nothing applies                               | 204 with an empty body; the row is gone                                    | happy · round-trip            |
| S2  | a set a content field holds                         | 409 carrying the count; the row survives                                   | conflict                      |
| S3  | a set only a spec key holds                         | 409 — the other surface is just as much in use                             | conflict                      |
| S4  | an unknown id · no capability · no cookie · a guest | 404, 403, 401, 401; the row survives                                       | notfound · forbidden · unauth |
| S5  | 🔴 a set an attachment group binds                  | 409 naming the group; the row survives                                     | conflict                      |
| S6  | the same set, read and listed                       | `usedBy` counts the binding                                                | happy                         |
| S7  | 🔴 retiring it, or giving it another key            | 409 both times; neither is written                                         | conflict                      |
| S8  | removing a member its group's attachments hold      | 409, then 200 with `force`; the value is retained and the force is audited | conflict · round-trip         |

**Not applicable.** `validation` (one string path parameter), `list`, `feature-gate`, `locale`, `pii`,
`ratelimit` (the edit is the expensive verb here and carries its own limit).

## Audit

`test/integration/field-sets.test.ts` → `a set nothing applies can be deleted; one in use cannot`
covers the content half. The spec half, the count in the message, the round-trip and the guards are new.
