---
id: PATCH /admin/taxonomies/{id}/terms/{termId}
auth: admin
feature: "—"
test: test/endpoint/admin/taxonomies-and-terms.test.ts
dependsOn:
  - POST /admin/taxonomies/{id}/terms
settings: []
i18n: error messages only
notes: "Also the reparent endpoint: a parentId change rebuilds the materialized path and depth of the term AND its whole subtree, after a cycle check and a SUBTREE-HEIGHT depth check, and gives the moved term a position at the end of its new siblings (#881)."
---

# PATCH /admin/taxonomies/{id}/terms/{termId} — scenarios

- **Auth:** admin · **Permission:** `taxonomy.edit`
- **Depends on:** `POST /admin/taxonomies/{id}/terms`
- **Test:** `test/endpoint/admin/taxonomies-and-terms.test.ts`

## One endpoint does two very different things

A scalar edit — name, slug, icon, metadata, `isActive` — is a row update. A `parentId` change is a
**tree move**: it re-runs the hierarchy and cycle rules, then rewrites `path` and `depth` for the term
and every descendant by prefix replacement, in one transaction. The two share a handler and share
almost nothing else, so they are scenario'd apart.

The cycle rule is the one with real coverage already: `test/integration/term-tree.test.ts` refuses a
move into a descendant at depths 1, 2 and 3, and from a middle node rather than only from the root —
the case a shallow parent-chain check passes. That file owns the rule, so this document references it
and asserts the endpoint-level 400 once rather than restating four cases.

## The depth check on a move is about the SUBTREE, not the term

The interesting arithmetic is here:

```ts
const subtreeHeight = descendants.reduce((m, d) => Math.max(m, d.depth), term.depth) - term.depth;
const newOwnDepth = childPathDepth(newParent).depth;
if (newOwnDepth + subtreeHeight > MAX_TERM_DEPTH) throw …
```

A term two levels from the bottom of its own branch cannot move to a spot where it would fit but its
grandchildren would not. Checking the moved term's own depth would pass that case and leave the tree
over the bound — the shape a leaf-only test cannot see. So the scenario moves a term **with a
subtree** to a spot that fits it and not its children.

## A move is also a change of position

The moved term joins a sibling set it was not ordered against, so it takes a new position: the end of
its new parent's children, `max(sortOrder) + 1` (#881). It used to carry its old index across, which
is how a term at `2` under one parent landed beside a term at `0` under another — harmless until that
parent grows a third child, at which point it is the same tie the create used to produce, re-created
by a move.

**Its descendants keep theirs.** They are still each other's siblings and their order was authored;
re-appending them would be a second defect wearing the first one's repair. S4c asserts exactly that,
because a scenario that only checks the moved term cannot tell the two apart.

`sortOrder` is not an accepted input on this endpoint either — see
`POST /admin/taxonomies/{id}/terms` for the argument and `docs/api-versioning.md` for the row.

## A rename has to reach the pages that show the name

`bustPageDependency("term", …)` is called for the **old** slug and, when the slug changed, for the
new one. Both, because composed pages were filed under the address they had at the time. Recorded
here; the fan-out itself belongs to M46 T46.3b's coverage.

## Not applicable

- **ownership**, **feature-gate**, **ratelimit**, **list**, **pii** — as for the create.
- **locale** — the translation resource is separate.

## Scenarios

| #   | Given / When                                                                                          | Then                                                                                                                                                                   | Class                  |
| --- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | `name` and `description` changed                                                                      | 200; both persist; depth and path untouched                                                                                                                            | `happy` · `round-trip` |
| S2  | `isActive: false`                                                                                     | 200; still present in the ADMIN tree, absent from the public one                                                                                                       | `happy` · `round-trip` |
| S3  | A slug already used in the same taxonomy                                                              | 409 `term.slug_exists`; the row is unchanged                                                                                                                           | `conflict`             |
| S4  | A `parentId` move within the taxonomy                                                                 | 200; the term and **every descendant** carry a rebuilt `path` and a shifted `depth` — the both-signs delta is **owned by `test/integration/term-tree.test.ts` (#750)** | `round-trip`           |
| S4b | A move of a term at index 2 under a parent whose new siblings end at 0                                | 200; the moved term is at **1**, the existing child still at 0, and the public tree shows it last (#881)                                                               | `round-trip`           |
| S4c | A move of a term **with children** of its own                                                         | 200; the moved term appends, and its children keep the order they were authored in (#881)                                                                              | `round-trip`           |
| S5  | A move into the term's own descendant                                                                 | 400 `term.move_into_descendant`; the tree is unchanged — the depth-1/2/3 and middle-node cases are **owned by `test/integration/term-tree.test.ts`**                   | `validation`           |
| S6  | A move of a term **with a subtree** to a spot where the subtree would not fit                         | 400 `term.too_deep`; nothing moved                                                                                                                                     | `validation`           |
| S7  | A parent in another taxonomy                                                                          | 400 `term.parent_other_taxonomy`                                                                                                                                       | `validation`           |
| S8  | `iconSlug` set while `imageAssetId` is already stored                                                 | 400 — the merged result is what is checked, not the patch                                                                                                              | `validation`           |
| S9  | A term id belonging to another taxonomy                                                               | 404 `term.not_found` — the path is scoped, not decorative                                                                                                              | `notfound`             |
| S10 | An unknown taxonomy id, and an unknown term id                                                        | 404 each                                                                                                                                                               | `notfound`             |
| S11 | No cookie, then a garbage token                                                                       | 401 both; nothing changed                                                                                                                                              | `unauth`               |
| S12 | An admin holding `media:manage` only                                                                  | 403; nothing changed                                                                                                                                                   | `forbidden`            |
| S13 | An operator of another organisation (a tenant) who holds the permission, writing a vocabulary or term | 403 `FORBIDDEN`, key `taxonomy.vocabularies_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds       | `forbidden`            |
