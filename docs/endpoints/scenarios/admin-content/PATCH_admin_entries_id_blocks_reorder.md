---
id: PATCH /admin/entries/{id}/blocks/reorder
auth: admin
feature: "—"
test: test/endpoint/admin/entry-blocks-and-versions.test.ts
dependsOn:
  - POST /admin/entries/{id}/blocks
settings: []
i18n: error messages only
notes: "Total AND atomic — the id set must match the entry's blocks exactly. The correct counterpart of #843, which is the same operation on content-type fields and is neither."
---

# PATCH /admin/entries/{id}/blocks/reorder — scenarios

- **Auth:** admin · **Permission:** `content.*.edit`
- **Depends on:** `POST /admin/entries/{id}/blocks`
- **Test:** `test/endpoint/admin/entry-blocks-and-versions.test.ts`

## This is the reorder that gets it right, and its twin is filed as a defect

`reorderBlocks` verifies the id set before renumbering anything:

```ts
const sameSet =
  existingIds.size === requested.size && [...requested].every((id) => existingIds.has(id));
if (!sameSet) throw new Error("reorderBlocks: the id set must match the entry's blocks exactly");
```

Two details do the work. The comparison is **size plus membership**, which catches a subset, a
superset and a duplicate in one expression — a repeated id shrinks the request's set below the
existing one. And the write uses `update`, not `updateMany`, so an id belonging to another entry
throws rather than matching nothing.

`PATCH /admin/content-types/{id}/fields/reorder` is the same operation on the sibling join table and
has neither property: a subset leaves two fields sharing a position, and a foreign id consumes an
index and shifts the whole order. That is **#843**, filed from T30.30, and this endpoint is the
worked example attached to it.

So the scenarios here are the mirror image of that document's skips: everything #843 asks for is
asserted live and passes.

## One thing not to copy along with the guard

`reorderEntryBlocks` wraps the call in a bare `catch {}` and maps **everything** to
`400 block.id_set_mismatch`. A genuine database failure inside the transaction would therefore be
reported to an operator as a malformed id set. Recorded rather than filed — nothing is lost and the
common path is right — and noted on #843 so the narrowing happens while the pattern is being lifted.

## Lenses

- **ui** — claimed a drag-and-drop editor needs the whole composition back to re-render. Served: the
  response is the entry, not the block list.
- **operator** — claimed a rejected reorder must not half-apply. It cannot: the set check runs before
  the transaction, and the transaction is atomic. S5 asserts the positions after a refusal.
- **customer / super-admin / ux** — dismissed. Admin-only, no tenant column, single call.

| #   | Given / When                                                | Then                                                                | Class              |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------- | ------------------ |
| S1  | two blocks, reversed as a complete list                     | 200; persisted `sortOrder` is `0,1` — contiguous, each exactly once | happy + round-trip |
| S2  | three blocks, a different permutation                       | 200; positions follow the new list                                  | happy + round-trip |
| S3  | 🔴 a subset of the entry's blocks                           | 400 `block.id_set_mismatch` — the case #843 accepts                 | validation         |
| S4  | 🔴 an id that is not a block of this entry                  | 400 — including a block belonging to **another** entry              | validation         |
| S5  | 🔴 a duplicated block id                                    | 400, and the positions are untouched afterwards                     | validation         |
| S6  | an empty list on an entry that has blocks                   | 400 — the set does not match                                        | validation         |
| S7  | a malformed body; then an unknown property                  | 400 `REQUEST_VALIDATION` with `details.fields`                      | validation         |
| S8  | an entry id that does not exist                             | 404 `NOT_FOUND`, never a 500                                        | notfound           |
| S9  | no cookie; then a garbage token                             | 401 both times, and the order is unchanged                          | unauth             |
| S10 | an admin holding `media:manage` instead of `content:manage` | 403, and the order is unchanged                                     | forbidden          |

**Not applicable:** `conflict` (no unique key written), `list`, `ownership` (org-scoped, covered by
`entry-scope.test.ts`), `feature-gate` (unflagged), `locale`, `pii`, `ratelimit` (admin default only).
