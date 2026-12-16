---
id: DELETE /admin/collections/{id}/items/{itemId}
auth: admin
feature: "—"
test: test/endpoint/admin/collection-membership.test.ts
dependsOn:
  - POST /admin/collections/{id}/items
settings: []
i18n: n/a
notes: "Closes the gap it leaves. A hole in the positions is not untidiness — a public read renders the stored order, so a gap tells an anonymous caller that something used to be there."
---

# DELETE /admin/collections/{id}/items/{itemId} — scenarios

- **Auth:** admin · **Permission:** `collections.edit`, reached by `content:manage` · **Tier:** `authenticated-write`, keyed by actor

## The gap is the whole subject

Removing a member from the middle leaves `[0, 1, 3]` unless something closes it, and that is not a
cosmetic problem. The public read renders the **stored** order, so a hole is a fact an anonymous
visitor can read: _something used to be here_. T52.6 says the rendered ordinals are contiguous; the
cheapest way to keep that true is for the stored positions to be contiguous too.

So the positions are **read back**, never counted. A count cannot tell `[0,1,2]` from `[0,1,3]`, and
the hole is the one that leaks.

## The two-pass shift, and why a one-statement version is not enough

`position` is unique within a collection, and PostgreSQL checks a unique constraint **row by row**
during an UPDATE. A single `SET position = position - 1 WHERE position > n` is refused for any
collection whose intermediate states collide. So the re-contiguation lifts every affected row clear
of the live range first, then brings them down — and the offset is derived inside the transaction
from `MAX(position)`, never a constant, because a hard-coded one is a bug waiting for a collection
big enough to reach it and the failure would be a unique violation in the middle of a reorder nobody
could reproduce.

The test that actually exercises this is the **reversal by removals**: remove the first repeatedly
and the surviving rows shift every time, which a one-statement shift cannot survive. Removing the
last one proves nothing — there is nothing above it to move.

## Scenarios

| #   | Given / When                                        | Then                                                                             | Class      |
| --- | --------------------------------------------------- | -------------------------------------------------------------------------------- | ---------- |
| 1   | Remove a member                                     | 204, and the row is gone                                                         | happy      |
| 2   | Remove from the **middle** of five                  | the remaining positions read back `0,1,2,3` — contiguous, in the surviving order | round-trip |
| 3   | Remove the **first**, then the **last**             | contiguous both times — the two edges the middle case does not cover             | round-trip |
| 4   | Reverse a whole collection by repeated removals     | contiguous at every step, which a one-statement shift cannot survive             | round-trip |
| 5   | Remove an entry member                              | the **entry still exists** — a rail arranges things, it does not own them        | round-trip |
| 6   | An `itemId` belonging to **another collection**     | 404, and that collection still holds it — never a cross-collection delete        | ownership  |
| 7   | A made-up `itemId`                                  | 404                                                                              | notfound   |
| 8   | A made-up collection id, and another organisation's | 404 about the rail                                                               | ownership  |
| 9   | No credentials / a garbage token                    | 401                                                                              | unauth     |
| 10  | An operator without `content:manage`                | 403, and the row is still there                                                  | forbidden  |

**Not applicable:** `validation` (no body; both ids are bounded path parameters), `conflict`, `list`,
`locale` (the shared 404), `pii` (204 has no body), `feature-gate`, `ratelimit` (area-level).

## Scenario 6 is a tenancy test wearing a membership costume

`{id}` and `{itemId}` are two independent ids, and the naive lookup is `findUnique({ where: { id:
itemId } })` — which would delete a member of a rail the caller never named. The service reads the
collection first and then `findCollectionItem(collection.id, itemId)`, so the item is located
**within** the rail. The assertion is not only the 404: it is that the other collection still holds
its row afterwards, because a delete that answered 404 _after_ doing the work would pass a
status-only test.
