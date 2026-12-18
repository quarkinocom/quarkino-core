---
id: POST /admin/taxonomies/{id}/terms
auth: admin
feature: "—"
test: test/endpoint/admin/taxonomies-and-terms.test.ts
dependsOn:
  - POST /admin/taxonomies/
settings: []
i18n: error messages only
notes: "Two bounds, not one: depth (MAX_TERM_DEPTH = 5) and WIDTH (MAX_TERMS_PER_TAXONOMY = 1000), because a wide flat vocabulary is exactly the shape a depth cap does not catch. A new term appends after its last sibling, per parent (#881); `sortOrder` is not an input."
---

# POST /admin/taxonomies/{id}/terms — scenarios

- **Auth:** admin · **Permission:** `taxonomy.create`
- **Depends on:** `POST /admin/taxonomies/`
- **Test:** `test/endpoint/admin/taxonomies-and-terms.test.ts`

## Five guards run before the write, and each rejects a different shape of wrong

`createTermForAdmin` is unusually dense, and the density is the point — a term is the node of a tree
that is read whole, cached whole, and rendered as a menu, so every property that keeps the tree
tractable has to be established at insert time:

| Guard                  | Refuses                                        |
| ---------------------- | ---------------------------------------------- |
| `assertHierarchy`      | a parent on a flat taxonomy                    |
| `assertSameTaxonomy`   | a parent belonging to another vocabulary       |
| `assertDepth`          | nesting past `MAX_TERM_DEPTH`                  |
| `assertWithinMaxTerms` | the 1001st term in one taxonomy                |
| `assertIconChoice`     | an icon slug **and** an uploaded asset at once |

The width bound is the one worth reading the reasoning for. The public tree read returns a taxonomy
whole and caches the result under one key, so the response and the cache value grow together until
one of them is the problem — and that failure is not gradual, it arrives all at once on whichever
instance first curates a large vocabulary. Paging the tree was considered and rejected, because a
tree is consumed whole; the bound is on the **write**, where somebody can still act on it.

**The width bound already has route-level coverage and is not re-tested here.**
`test/integration/term-tree.test.ts` seeds `MAX_TERMS_PER_TAXONOMY` rows directly, drives the create
through this endpoint, asserts the 400 and the unchanged count — and then asserts that a taxonomy one
short of the cap still accepts one, without which the first case would pass against a cap set
anywhere at all, including one that refuses every create. That pair is the rule; writing a second
copy here would give the rule two homes that disagree the day it moves.

## A new term takes the next place in its parent's order

`createTerm` appends: `max(sortOrder) + 1` among the siblings — the **full** sibling key, taxonomy and
parent — or `0` when there are none, computed in the same transaction as the create (#881). It used to
write nothing at all and take the column default of `0`, so every sibling of a fresh vocabulary tied
and the public tree fell back to `createdAt`. That is usually the order the editor wanted, and it
stopped being so the moment anything was reordered, which is the worst version: deterministic,
plausible, and not what anybody asked for.

**Why `max + 1` and not `count()`.** They agree exactly until a term is deleted. Create three, delete
the first, create a fourth: the survivors are at `1,2`, the count is `2`, and a count-based index
writes the new row at `2` — a duplicate produced by the code that exists to avoid one. S14b is the
scenario that separates them; S14 alone passes under either.

**`sortOrder` is no longer an accepted input**, here or on the update. A term's position is assigned
by this endpoint, moved by a reparent and authored by `PATCH .../terms/reorder`, which is total since
#975. A fourth way to write the column is a way to write one that is a permutation of nothing, and it
was the only one with no check in front of it. See `docs/api-versioning.md`.

**Parallel creates are serialised, and it took measuring to know they had to be.** `max + 1` on its own
is a check-then-act: every aggregate that runs before the first insert commits sees the same maximum.
Six parallel creates against one parent produced `[0,0,0,0,4,5]` (measured on the spec surface, which
has the identical shape). `nextSortOrder` therefore takes a `pg_advisory_xact_lock` on the sibling
scope inside the create's transaction — on the **scope**, not on a parent row, because a root term's
parent is `null` and `SELECT … FOR UPDATE` on a row that does not exist locks nothing. S14c asserts it
(#903 AC4).

A unique index on `(taxonomyId, parentId, sortOrder)` was the alternative and is the worse one twice
over: it would refuse the total reorder, which renumbers row by row and collides with itself half way
through, and it cannot be added at all over the vocabularies whose terms already tie at `0`.

**What is still not promised:** contiguity. A delete leaves a gap, deliberately — filling it would
mean renumbering rows nobody asked to move. The guarantee is distinctness, and any order can be
authored exactly by one reorder.

## Not applicable

- **ownership** — a term is instance-wide.
- **feature-gate**, **ratelimit**, **list**, **pii** — no flag, no limiter, not a collection, no user.
- **locale** — the term's name is written in the base language here; the translation endpoint is a
  separate resource with its own document.

## Scenarios

| #    | Given / When                                                                                          | Then                                                                                                                                                             | Class                  |
| ---- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1   | A root term                                                                                           | 201; `depth: 0`, `parentId: null`, `isActive: true`; the row persists                                                                                            | `happy` · `round-trip` |
| S2   | A child of it                                                                                         | 201; `depth: 1` and a materialized `path` under the parent                                                                                                       | `happy` · `round-trip` |
| S3   | The same slug twice in one taxonomy                                                                   | 409 `term.slug_exists`; one row                                                                                                                                  | `conflict`             |
| S4   | The same slug in a **different** taxonomy                                                             | 201 — uniqueness is per vocabulary, not global                                                                                                                   | `conflict`             |
| S5   | A parent belonging to another taxonomy                                                                | 400 `term.parent_other_taxonomy`; nothing created                                                                                                                | `validation`           |
| S6   | A parent on a flat taxonomy                                                                           | 400 `term.taxonomy_flat`                                                                                                                                         | `validation`           |
| S7   | A parent already at `MAX_TERM_DEPTH`                                                                  | 400 `term.too_deep`, naming the limit                                                                                                                            | `validation`           |
| S8   | A taxonomy already holding `MAX_TERMS_PER_TAXONOMY` terms                                             | 400 `term.too_many` naming the max, and one short of it still accepts — **owned by `test/integration/term-tree.test.ts`**, referenced not repeated               | `validation`           |
| S9   | `iconSlug` and `imageAssetId` together, then an unknown `imageAssetId`                                | 400 each; nothing created                                                                                                                                        | `validation`           |
| S10  | A body with no `slug`, then a slug carrying the display name's capitals                               | 400 `REQUEST_VALIDATION` naming `slug` each time — a slug is `^[a-z0-9-]+$` and a name is not                                                                    | `validation`           |
| S11  | A taxonomy id that names nothing                                                                      | 404 `taxonomy.not_found`                                                                                                                                         | `notfound`             |
| S12  | No cookie, then a garbage token                                                                       | 401 both; nothing created                                                                                                                                        | `unauth`               |
| S13  | An admin holding `media:manage` only                                                                  | 403; nothing created                                                                                                                                             | `forbidden`            |
| S14  | Three terms created in a row, then two children of the first                                          | roots are `0,1,2` and the children restart at `0,1` — the counter is per parent (#881)                                                                           | `round-trip`           |
| S14b | Create `a,b,c`, delete `a`, create `d`                                                                | 🔴 `d` is `3`, not `2` — `max + 1`, not `count()`; the two agree until something is deleted (#881)                                                               | `round-trip`           |
| S15  | A create body carrying `sortOrder`                                                                    | 400 `REQUEST_VALIDATION` — the position is assigned, not supplied (#881)                                                                                         | `validation`           |
| S16  | An operator of another organisation (a tenant) who holds the permission, writing a vocabulary or term | 403 `FORBIDDEN`, key `taxonomy.vocabularies_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`            |
