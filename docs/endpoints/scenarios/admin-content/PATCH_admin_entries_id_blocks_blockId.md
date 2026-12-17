---
id: PATCH /admin/entries/{id}/blocks/{blockId}
auth: admin
feature: "—"
test: test/endpoint/admin/entry-blocks-and-versions.test.ts
dependsOn:
  - POST /admin/entries/{id}/blocks
settings: []
i18n: error messages only
notes: "Editing a block's REFERENCE moves an edge on the PARENT entry — so an edit here changes what a delete somewhere else is allowed to do."
---

# PATCH /admin/entries/{id}/blocks/{blockId} — scenarios

- **Auth:** admin · **Permission:** `content.*.edit`
- **Depends on:** `POST /admin/entries/{id}/blocks`
- **Test:** `test/endpoint/admin/entry-blocks-and-versions.test.ts`

## An edit here changes what a delete elsewhere may do

Changing a block's REFERENCE from entry A to entry B re-runs `syncEntryReferences` on the parent,
which replaces the whole edge set. So after the edit, A is deletable and B is not — and neither
entry was touched by the request.

That is correct and it is genuinely surprising, which is why S3 asserts **both directions**: the new
target's delete is refused, and the old target's delete now succeeds. Asserting only the first would
pass against an implementation that adds edges and never removes them, which is the more likely bug
and the one that would slowly make everything undeletable.

## The id pair, again

The block id is checked against the entry id: a block belonging to a different entry is a 404, not an
edit applied to somebody else's page. Same shape as the version read, and worth its own scenario for
the same reason — a plain "unknown id" 404 passes against an implementation that ignores the entry
half of the path.

## Lenses

- **operator** — claimed re-pointing a block should not require deleting and re-adding it. It does
  not; that is the endpoint.
- **ui** — claimed the whole composition back. Served.
- **customer** — claimed the public page must reflect the edit. It does, through the page cache bust
  the service performs; the caching surface belongs to M46 and is not restated here.
- **super-admin / ux** — dismissed.

| #   | Given / When                                                    | Then                                                                  | Class              |
| --- | --------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------ |
| S1  | new `data` for an existing block                                | 200; the block's stored data is the new one                           | happy + round-trip |
| S2  | a second block on the same entry — a different subject          | 200; the first block's data is untouched                              | happy + round-trip |
| S3  | 🔴 re-pointing a block's REFERENCE from A to B                  | B's `DELETE` becomes a 409 **and** A's `DELETE` now succeeds          | round-trip         |
| S4  | data breaking a configured field rule                           | 422 `VALIDATION_FAILED` with `details.fields`; the block is unchanged | validation         |
| S5  | 🔴 a block id belonging to a **different** entry                | 404 — the pair is checked                                             | notfound           |
| S6  | a block id that does not exist; an entry id that does not exist | 404 both times, never a 500                                           | notfound           |
| S7  | an unknown property in the body                                 | 400 `REQUEST_VALIDATION` naming it                                    | validation         |
| S8  | no cookie; then a garbage token                                 | 401 both times, and the block is unchanged                            | unauth             |
| S9  | an admin holding `media:manage` instead of `content:manage`     | 403, and the block is unchanged                                       | forbidden          |

**Not applicable:** `conflict`, `list`, `ownership` (org-scoped, covered by `entry-scope.test.ts`),
`feature-gate` (unflagged), `locale`, `pii`, `ratelimit` (admin default only).

## Files are checked in the entry's organisation (F-051)

An edit of a block's data validates its files against the entry's organisation, as adding one does. Another asset of that organisation is accepted; an asset only the root holds is a 422 and the stored data is unchanged.
