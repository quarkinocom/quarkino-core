---
id: DELETE /admin/taxonomies/{id}/terms/{termId}
auth: admin
feature: "—"
test: test/endpoint/admin/taxonomies-and-terms.test.ts
dependsOn:
  - POST /admin/taxonomies/{id}/terms
settings: []
i18n: error messages only
notes: "Cascade is a DECISION (D52.6), not a default: a delete takes the whole subtree and every EntryTerm row with it. Refuse-while-children and reparent-to-grandparent were both considered and rejected."
---

# DELETE /admin/taxonomies/{id}/terms/{termId} — scenarios

- **Auth:** admin · **Permission:** `taxonomy.destroy`
- **Depends on:** `POST /admin/taxonomies/{id}/terms`
- **Test:** `test/endpoint/admin/taxonomies-and-terms.test.ts`

## The bundle's AC2 asks which rule this follows, and the schema answers in writing

The criterion is that deleting a term with children _follows the documented rule — refuse, cascade or
reparent — and leaves no orphan rows pointing at a missing parent_. The rule is **cascade**, and it
is argued at the column rather than assumed:

> Refusing while children exist makes deleting a mis-built branch an N-step chore from the leaves up,
> and an editor who wants the branch gone gets no way to say so. Reparenting children to the
> grandparent silently changes what the surviving terms **mean** — "Diving" promoted out of "Watches"
> is no longer the same category — and it rewrites the materialized path of a subtree nobody asked to
> move.

So the orphan half of AC2 is satisfied structurally: there is no surviving child to point anywhere,
because the children are gone too. The scenario asserts the whole set — the term, its child, its
grandchild and the `EntryTerm` rows — rather than the term alone, since a partial cascade is exactly
what "no orphan rows" is asking about.

## What survives is as important as what does not

Entries are untouched; they lose a classification, not their existence. And a _leaf_ delete must
leave its ancestors alone — the cheap mistake in a materialized-path tree is a prefix match that
deletes upward as easily as downward.

## Not applicable

- **validation** — no body.
- **conflict** — a term in use is deleted along with its use; nothing blocks it.
- **feature-gate**, **ratelimit**, **list**, **pii**, **locale** — as for the sibling writes.

## Scenarios

| #   | Given / When                                                                                          | Then                                                                                                                                                             | Class                    |
| --- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| S1  | A parent with a child and a grandchild, one entry classified under the grandchild                     | 204; all three terms gone, the `EntryTerm` row gone, the entry still present                                                                                     | `happy` · `round-trip`   |
| S2  | A leaf deleted                                                                                        | 204; its parent and grandparent are still there                                                                                                                  | `round-trip`             |
| S3  | The public tree afterwards                                                                            | the branch is gone immediately — the cached tree is busted, not left to expire                                                                                   | `round-trip`             |
| S4  | The same id deleted again                                                                             | 404 `term.not_found`                                                                                                                                             | `notfound`               |
| S5  | Taxonomy B's path with taxonomy A's term id                                                           | 404, **and A's term still exists**                                                                                                                               | `notfound` · `ownership` |
| S6  | An unknown taxonomy id                                                                                | 404                                                                                                                                                              | `notfound`               |
| S7  | No cookie, then a garbage token                                                                       | 401 both; the term survives                                                                                                                                      | `unauth`                 |
| S8  | An admin holding `media:manage` only                                                                  | 403; the term survives                                                                                                                                           | `forbidden`              |
| S9  | An operator of another organisation (a tenant) who holds the permission, writing a vocabulary or term | 403 `FORBIDDEN`, key `taxonomy.vocabularies_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`              |
