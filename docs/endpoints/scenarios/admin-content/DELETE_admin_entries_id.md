---
id: DELETE /admin/entries/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/entries.test.ts
dependsOn:
  - POST /admin/entries/
settings: []
i18n: error messages only
notes: "A soft delete: the row releases its names (#858), is listed in the trash (`?deleted=only`) and is restored by `POST /{id}/restore` (#1103)."
perf:
  notBenchable: "destructive — the row is soft-deleted after the first request and every one after it measures the 404"
---

# DELETE /admin/entries/{id} — scenarios

- **Auth:** admin · **Permission:** `content.*.destroy`
- **Depends on:** `POST /admin/entries/`
- **Test:** `test/endpoint/admin/entries.test.ts`

## A delete that does five other things first, and each of them is deliberate

`deleteEntryForAdmin` is not a one-liner and the order matters:

1. **Refuse if anything references it** — `assertNoIncomingReferences` throws a 409 naming the count.
   That is T30.31 AC5, and it is the "refuse" half of the contract rather than the "null the
   reference" half.
2. **Lift the children to the grandparent** — not a cascade (one confirm would destroy an invisible
   amount of work) and not a refusal (an operator with a deep tree could then delete nothing). A
   root's children become roots, and the count comes back so the response can say how many moved.
3. **Bust the page cache while the outgoing edges still exist**, so the targets' pages refresh. Bust it again once the row is soft-deleted, so a page a reader stored in between is dropped (F-185).
4. **Soft-delete**, then re-anchor collection items onto a surviving sister — a curated rail points at
   one locale's entry and renders the reader's sister, so deleting the anchor would take the member
   out of every locale's rail rather than its own.
5. **Drop the edges and the media attachments**, so a deleted entry's photographs stop counting as
   usages and stop refusing the asset's own deletion.

Each of those is a scenario somebody could write; most belong to the bundles that own those surfaces.
What this document asserts is (1), because it is the acceptance criterion, and the public read
afterwards, because AC5's second clause is "never leaves a public read 500ing".

## Why AC5's "never 500s" is hard to test in anger

The criterion asks that deleting a referenced entry never leaves a public read failing. It is
difficult to reach that state on purpose, and the reason is a guard one endpoint over: publishing a
page whose REFERENCE field points at a **draft** is refused with
`422 VALIDATION_FAILED` naming the field. So a live page cannot link to something a visitor cannot
open, and by the time a delete could dangle a reference, the delete has already been refused with a 409.

Two guards on the same hazard from opposite ends — one at publish, one at delete. S2 asserts both in
sequence, because a scenario that only checked the 409 would not notice if the publish-time half
disappeared.

## What the soft delete gives back

It used to give back nothing. Both unique constraints covered live and dead rows alike, every admin
read excluded soft-deleted rows, and nothing restored one, so the URL was consumed for good by a
record the operator could not see: **#858**. Since then:

- both name indexes are partial on `deleted_at`, so a deleted entry releases its slug and url key
  (#858; S6 here, S6c on the create document);
- `GET /admin/entries?deleted=only` lists the trash, to an operator who may delete (#1103);
- `POST /admin/entries/{id}/restore` brings an entry back as a draft, re-minting a name somebody
  took meanwhile (#1103; its own document).

## Lenses

- **operator** — claimed "I deleted the wrong thing" had no answer. It did not; it does now, through
  the trash and the restore (#858, #1103).
- **customer** — claimed a deleted page must stop being served. Asserted: public 404 in S1.
- **ui** — claimed the response should say what moved. It does: `reparented` counts the children
  lifted, which is how an operator who did not expect to restructure the tree finds out here rather
  than from the site.
- **super-admin / ux** — dismissed beyond the above.

| #   | Given / When                                                | Then                                                                                          | Class              |
| --- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 a PUBLISHED entry nothing references                     | 204; `deletedAt` set; the **public URL 404s** and `GET /{id}` 404s                            | happy + round-trip |
| S2  | 🔴 an entry another entry's REFERENCE field points at       | 409 naming the count; the row is **not** deleted, and the referrer's public read is still 200 | conflict           |
| S3  | the same entry after the referrer is removed                | 204 — the refusal was about references, and clearing them lifts it                            | happy + round-trip |
| S4  | 🔴 the deleted entry, then publish / patch / schedule on it | 404 from all three — a deleted row cannot be operated on                                      | round-trip         |
| S5  | the admin list after the delete                             | the entry is absent, and the total reflects that                                              | list               |
| S6  | 🔴 creating a new entry with the deleted entry's slug       | 201 — the deleted row no longer holds it (#858; skipped until then)                           | conflict           |
| S7  | an id that does not exist; then one that is not a cuid      | 404 `NOT_FOUND` both times, never a 500                                                       | notfound           |
| S8  | no cookie; then a garbage token                             | 401 both times, and the entry is **not** deleted                                              | unauth             |
| S9  | an admin holding `media:manage` instead of `content:manage` | 403, and the entry is not deleted                                                             | forbidden          |

**Not applicable:** `validation` (no body, no query), `ownership` (org-scoped, covered by
`entry-scope.test.ts`), `feature-gate` (unflagged), `locale`, `pii`, `ratelimit` (admin default only).
