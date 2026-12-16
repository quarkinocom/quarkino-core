---
id: GET /admin/entries/{id}/references/incoming
auth: admin
feature: "—"
test: test/endpoint/admin/entry-blocks-and-versions.test.ts
dependsOn:
  - POST /admin/entries/{id}/blocks
  - DELETE /admin/entries/{id}
settings: []
i18n: error messages only
notes: "#866 closed — an entry id the caller cannot reach is now a 404 here too, and the 404 is declared; a real entry with nothing pointing at it still answers 200 with an empty list."
---

# GET /admin/entries/{id}/references/incoming — scenarios

- **Auth:** admin · **Permission:** `content_types.view` (the block router's gate, not the entry router's)
- **Depends on:** `POST /admin/entries/{id}/blocks`, `DELETE /admin/entries/{id}`
- **Test:** `test/endpoint/admin/entry-blocks-and-versions.test.ts`
- **Tenancy (#866):** `test/endpoint/admin/entry-subresource-tenancy.test.ts` — the 🔒 rows below

## The list is complete, and the interesting half is why

T30.32 AC3 asks that a reference reaching this entry **through a block** appear here, not only one
through the entry's own relation field. It does, and the reason is worth reading rather than assuming:

```ts
// syncEntryReferences
walkRefs(resolveFields(entryType), entry.data, collected);
for (const block of entry.blocks) {
  const blockType = await getType(block.blockTypeId);
  if (blockType) walkRefs(resolveFields(blockType), block.data, collected);
}
await replaceEdgesForEntry(entryId, edges);
```

The edge set is **replaced whole** from both sources on every write. That is the property that makes
this safe, and it is also the one an obvious-looking refactor would break: if the entry's own update
path replaced edges from `entry.data` alone, every block-derived edge would vanish on the next
unrelated save, the list would go quiet, and the delete guard would go quiet with it. Both
`createEntryAdmin` and `updateEntryAdmin` call `syncEntryReferences` rather than the narrower
`replaceEdgesForEntry`, so it does not happen. S3 asserts it directly: add a block reference, then
make an unrelated edit to the host entry, then check the list is still right.

**On AC3's third example.** It also names "a taxonomy term". A TAXONOMY field stores term ids, not
entry ids, so there is no entry-to-entry edge through one and nothing for this endpoint to report;
terms travel on their own relation (`GET /admin/entries/{id}` returns `terms`). The criterion looks
like it was written against an earlier shape. Recorded rather than worked around, per the milestone's
instruction about generated premises that have moved.

## An empty list used to mean two different things (#866, closed)

For an entry that exists and nothing points at, the answer is `200 { references: [] }`. For an entry
id that does not exist **the answer was the same**, because `listIncomingWithFrom` is a `findMany` on
the edge table and the route's response schema declared no 404 at all — the only operation of the 39
under `/admin/entries/{id}/…` that declared none.

This endpoint exists to make deletion safe. An operator pasted a stale or mistyped id, read "nothing
references this", and proceeded against a different page than the one they checked.

It was not alone, and that is what settled it as a defect: seven sibling `GET` sub-resources 404'd
an unknown id and two did not — this one and `GET /admin/entries/{id}/versions`. Both now resolve the
entry through `findEntryInOrganization(id, access)` before they read the edge table, so the two cases
are separate answers: **404** for an id the caller cannot reach, **200 with an empty list** for a
real entry nothing points at. Both are asserted, in that order, in S1 and S5.

`priority::low` was right about the blast radius and wrong about nothing: the **enforcement** is
independent and was always correct — `deleteEntryForAdmin` runs `assertNoIncomingReferences` against
the same table with the real id — so this misled the person, never the guard.

## Lenses

- **operator** — the lens this endpoint serves. Its claim is the ambiguity above, and it survives.
- **ui** — claimed a confirmation dialog needs each referrer's title, slug and status to be worth
  showing. All three are on the row. Served.
- **customer** — dismissed; admin-only, and the rows carry no user object.
- **super-admin** — claimed a referrer in another organisation should still count, or the guard is
  wrong. That is still true of the ROWS and is deliberate: what an entry is referenced BY is a fact
  about the instance, and hiding a cross-organisation referrer would make the delete guard and this
  list disagree. What changed with #866 is the **subject**: the entry named in the path is resolved
  in the caller's organisation first, so an id they may not name answers 404 rather than listing that
  tenant's referrers by title and slug. Referrers are unfiltered; the question is not.

| #   | Given / When                                                 | Then                                                                        | Class     |
| --- | ------------------------------------------------------------ | --------------------------------------------------------------------------- | --------- |
| S1  | an entry nothing points at                                   | 200 `{ references: [] }`                                                    | happy     |
| S2  | an entry referenced by another entry's own relation field    | 200; one row with the referrer's id, title, slug, status and `fieldKey`     | happy     |
| S3  | 🔴 an entry referenced from inside another entry's **block** | the row appears — **and still appears after an unrelated edit to the host** | happy     |
| S4  | 🔴 the same entry, offered to `DELETE`                       | 409 — the list and the delete guard agree                                   | conflict  |
| S5  | 🔴 an unknown, malformed or soft-deleted entry id            | 404 (#866) — and a real entry with no referrers still answers `200 []`      | notfound  |
| S5b | 🔒 an entry id belonging to another organisation             | 404, indistinguishable from an id that does not exist                       | ownership |
| S6  | no cookie; then a garbage token                              | 401 both times                                                              | unauth    |
| S7  | an admin holding `media:manage`; then a customer             | 403 both times                                                              | forbidden |
| S8  | any successful read                                          | no credential material at any depth                                         | pii       |

**Not applicable:** `round-trip` (read-only), `validation` (path id only), `list` (a complete set, not
a paged collection — a paged delete-guard would be a defect), `ownership` (covered by S5b),
`feature-gate` (unflagged), `locale`, `ratelimit` (admin default only).
