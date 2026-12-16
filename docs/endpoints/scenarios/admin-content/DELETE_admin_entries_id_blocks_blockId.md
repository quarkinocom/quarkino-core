---
id: DELETE /admin/entries/{id}/blocks/{blockId}
auth: admin
feature: "—"
test: test/endpoint/admin/entry-blocks-and-versions.test.ts
dependsOn:
  - POST /admin/entries/{id}/blocks
settings: []
i18n: error messages only
notes: "`?force=true` is required when the block contains rows — the same refuse-by-default-and-audit shape M35 uses for item fields."
perf:
  notBenchable: "destructive — the block is gone after the first request and every one after it measures a 404"
---

# DELETE /admin/entries/{id}/blocks/{blockId} — scenarios

- **Auth:** admin · **Permission:** `content.*.destroy`
- **Depends on:** `POST /admin/entries/{id}/blocks`
- **Test:** `test/endpoint/admin/entry-blocks-and-versions.test.ts`

## Refused by default when it would take content with it

A block that contains rows is not removed without `?force=true`. That is the same shape M35 T35.2c
uses for removing an item field, and the reasoning is the same: the removal is irreversible, the
amount of work it destroys is invisible from the button, and the operator is the only one who can
judge it. An empty block goes without ceremony, because there is nothing to warn about — and a
warning that fires for the harmless case teaches a reader to skim it.

## Removing a block releases its references

The block's REFERENCE edges are the parent entry's, so removing the block removes them, and an entry
that was undeletable because of it becomes deletable. S3 asserts that, for the reason the PATCH
document gives: an implementation that adds edges and never removes them would pass every "the guard
refuses" scenario and slowly make the whole catalogue undeletable.

## Lenses

- **operator** — claimed the refusal should say how much is inside. It is a `force` flag rather than a
  count; less informative than M35's "would discard values on N item(s)", and defensible because the
  rows are visible in the editor the operator is looking at. Recorded, not filed.
- **customer** — claimed removing a block must not break the page. The composition is re-read; nothing
  dangles.
- **ui / super-admin / ux** — dismissed.

| #   | Given / When                                                    | Then                                                              | Class              |
| --- | --------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------ |
| S1  | an empty block                                                  | 200; the composition no longer contains it                        | happy + round-trip |
| S2  | one of two blocks — a different subject                         | 200; the other block survives, and the positions stay usable      | happy + round-trip |
| S3  | 🔴 a block holding the only REFERENCE to another entry          | after removal, that entry's `DELETE` succeeds — the edge went too | round-trip         |
| S4  | a block containing rows, without `force`                        | 400; the block is still there                                     | conflict           |
| S5  | the same with `?force=true`                                     | 200; the block and its rows are gone                              | happy + round-trip |
| S6  | 🔴 a block id belonging to a **different** entry                | 404 — the pair is checked                                         | notfound           |
| S7  | a block id that does not exist; an entry id that does not exist | 404 both times, never a 500                                       | notfound           |
| S8  | no cookie; then a garbage token                                 | 401 both times, and the block survives                            | unauth             |
| S9  | an admin holding `media:manage` instead of `content:manage`     | 403, and the block survives                                       | forbidden          |

**Not applicable:** `validation` (the only input is `force`, covered by S4/S5), `list`, `ownership`
(org-scoped, covered by `entry-scope.test.ts`), `feature-gate` (unflagged), `locale`, `pii`,
`ratelimit` (admin default only).
