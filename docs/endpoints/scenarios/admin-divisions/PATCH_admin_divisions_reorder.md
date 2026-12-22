---
id: PATCH /admin/divisions/reorder
auth: admin
feature: "—"
test: test/endpoint/admin/divisions.test.ts
dependsOn:
  - POST /admin/divisions/
settings: []
i18n: n/a
notes: "Per sibling set, and refused entirely if any id belongs to another — a partly applied reorder is an order nobody asked for."
---

# PATCH /admin/divisions/reorder — scenarios

- **Auth:** admin · **Permission:** `divisions.edit` (expanded from `settings:manage`)
- **Test:** `test/endpoint/admin/divisions.test.ts`

## One sibling set, all or nothing

Every id in `orderedIds` must belong to the named parent's set, each once, and the request is refused
before any write if one does not. A partly applied reorder is a set whose order nobody asked for, and
the operator who sent it has no way to tell which half landed.

**A subset is accepted (F-322).** The places listed come first in the order given and the others keep
their order after them; the whole set is renumbered `0..n-1` in the same transaction, so nothing is left
to chance. `orderedIds` is capped at 500 per request, and a set larger than that is arranged in steps
(`test/endpoint/admin/divisions-tree.test.ts` orders a set of 520).

The response is the whole sibling set in its new order, and it is the one read on this resource that is
**not** paginated — deliberately: it is one sibling set, the thing the request just arranged. The list
read, which is bounded by nothing, is paginated.

## The round-trip has to read the rows

The response echoes the set, so a scenario that asserted only the response would pass with nothing
written. S2 reads `sortOrder` back from the database, and it also asserts that a place in **another** set
did not move — a reorder is per set, and the cheapest wrong implementation renumbers everything.

| #   | Given / When                                                     | Then                                                                                                   | Class              |
| --- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------ |
| S1  | `orderedIds: []` · 501 ids · no `orderedIds` · an undeclared key | 400 each, naming `orderedIds` where the schema saw it                                                  | validation         |
| S2  | two provinces reordered under their country                      | 200; the stored `sortOrder` follows the given order; the continent's own position is untouched         | round-trip         |
| S2b | the same reorder                                                 | the response is the whole sibling set in its new order, and is the one read here that is not paginated | happy              |
| S3  | an id belonging to another parent's set                          | 400 before any write — a partly applied reorder is an order nobody asked for                           | validation         |
| S4  | an admin without `settings:manage`, then no cookie               | 403, then 401                                                                                          | forbidden · unauth |

Rows S3 and S4 are proved by the blocks this file already carried from M54 T54.4 and are referenced
rather than rewritten.

**Not applicable.** `notfound` (an id outside the set is a 400 naming the reason, not a 404 — the set is
the subject, not the id), `conflict`, `list`, `feature-gate`, `locale`, `pii`, `ratelimit`, `ownership`.
