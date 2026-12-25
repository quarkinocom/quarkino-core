---
id: PATCH /admin/divisions/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/divisions.test.ts
dependsOn:
  - POST /admin/divisions/
settings: []
i18n: the base name only; other locales are the translations route
notes: "🔴 `parentId` is NOT an update field — moving is its own endpoint, so a rename can never be a reparent."
---

# PATCH /admin/divisions/{id} — scenarios

- **Auth:** admin · **Permission:** `divisions.edit` (expanded from `settings:manage`)
- **Test:** `test/endpoint/admin/divisions.test.ts`

## 🔴 A rename can never be a reparent

`parentId` is absent from the update body, and that is the load-bearing line on this endpoint. Moving is
its own route because a reparent has to run the cycle test and rewrite every descendant's path and
depth. A `parentId` accepted here would make every rename a possible move — and a move that skipped the
move endpoint would skip both of those with it, leaving a subtree whose paths describe a tree that no
longer exists.

`sortOrder`, `path` and `depth` are absent for the same family of reasons, and opening the update schema
reddens the scenario that sends all four.

## What a rename must leave alone

The position. S3 reads `path` and `depth` back after changing coordinates, because "the update worked"
and "the update only did what it said" are different claims and the second is the one a tree needs.

| #   | Given / When                                                   | Then                                                                                      | Class              |
| --- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------ |
| S1  | an id the tree does not have                                   | 404 in the standard envelope                                                              | notfound           |
| S2  | `parentId` · `sortOrder` · `path` · `depth`                    | 400 each — none of the four is an update field                                            | validation         |
| S3  | new coordinates                                                | 200; the coordinates change and `path`/`depth` do not                                     | happy · round-trip |
| S4  | a level change that would leave a child at or above its parent | 400 — the tree's invariant is checked against the CHILDREN, not only the parent           | validation         |
| S5  | a new name                                                     | 200; the name changes and the position does not                                           | happy · round-trip |
| S6  | an admin without `settings:manage`, then no cookie             | 403, then 401                                                                             | forbidden · unauth |
| S2b | a rename onto a sibling's name                                 | 409 `geo.sibling_name_taken`; the stored name is unchanged (#977's census — it was a 500) | conflict           |
| S7  | `{isActive: false}`, then `{isActive: true}`                   | 200 each; the row and an address naming it stay, `isActive` follows                       | happy · round-trip |
| S8  | `{isActive: "no"}`                                             | 400 naming `isActive`                                                                     | validation         |
| S9  | `sourceKey` · `packKey`                                        | 400 each — a pack and the importer write them, never this route                           | validation         |

Rows S4–S6 are proved by the blocks this file already carried from M54 T54.4 and are referenced rather
than rewritten.

## 🔴 The rename is where the sibling collision actually happens

`@@unique([parentId, level, name])` means a rename can lose at the index too, and nothing translated
it — a **500**, on a route that did not declare 409 either. It is the likelier of the two doors:
somebody corrects a typo _into_ a name the parent already holds. The repair answers it on both, which
is #954's whole lesson — the create having a translator says nothing about the rename. S2b asserts it
and asserts the stored name did not move, because a status-only assertion passes against a handler
that writes first and answers afterwards.

**Not applicable.** `list`, `feature-gate`, `pii`, `ratelimit`, `ownership`.

## In the reader's language (#221)

`geo.level_not_deeper` and `geo.sibling_name_taken` name the levels in the reader's words (`geo.level.*`: «شهر», "city"), not as the code spells them. `messageParams` keeps the levels' codes; `messageTerms` names their keys (`test/unit/division-validation.test.ts`, `test/integration/error-message-key.test.ts`).
