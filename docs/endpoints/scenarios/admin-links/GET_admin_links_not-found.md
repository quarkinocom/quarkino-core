---
id: GET /admin/links/not-found
auth: admin
feature: "—"
test: test/endpoint/admin/not-found-collector.test.ts
dependsOn: []
settings:
  - not_found_max_paths
  - not_found_resurface_after_hits
i18n: n/a
notes: "A bounded queue, busiest first. A path can leave this list with nobody acting — eviction is ordered, and that order is the contract."
---

# GET /admin/links/not-found — scenarios

- **Auth:** admin · **Permission:** `links.list` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/not-found-collector.test.ts`
- **Whose:** the instance's. An operator acting for one organisation is 403 `organization.instance_only` (#222), covered by `test/endpoint/_meta/instance-writes.test.ts`.

## Busiest first, because that is the question being asked

The default sort is `-hitCount` then `-lastSeenAt`, and it is a composite, so the schema advertises no
single `default` value — it says the order in words instead rather than publishing a `default` that is
only half the truth. The reason is in the service: the question an operator is answering is "which
broken link is costing the most", and the answer to that is never the most recent one.

Four columns are sortable and nothing else pretends to be useful: the two counts an operator ranks by
and the two dates that answer "what started breaking this week".

## 🔴 The list is LOSSY by design, and the loss is ordered

`evictIfOverCap` runs after a new path is created and takes the table back to a low-water mark. So a row
can leave this list with nobody having acted on it — which would be alarming if the order were
arbitrary, and it is not:

1. **Undismissed before dismissed.** A dismissal is an operator decision, and evicting it would let the
   path return as a fresh row on the scanner's next pass, which is the behaviour the dismissal was
   expressing a preference against.
2. **Fewest hits, then least recently seen** — which is exactly a scanner's own output: a thousand paths
   hit once each, never again.
3. **Then `id`**, so the eviction is decided by the policy rather than by the query plan (#697). All
   three keys above tie readily — one scan files a hundred paths with one `hitCount`, one `lastSeenAt`
   and no dismissal — and a tie without a total order leaves Postgres free to drop either row.

S8 asserts the whole of that, because "the table stays bounded" on its own is satisfied by a policy that
throws away the broken link the operator was about to fix.

## The queue and the review are one endpoint

`dismissed` defaults to `false` and shows the working queue; `true` shows what was dismissed. Not a
second endpoint and not a filter that can be left off — the default matters, because a queue that
silently included dismissed rows would make dismissal look broken.

## The search is lower-cased, and that is the convention

`path: { contains: query.search.toLowerCase() }`, with the reason in the service: the stored path is
lower-cased by `normalisePath`, so a term typed in the case the operator saw in their own logs still
finds the row. The sibling redirect list does the same. (The short-link list does not, which is #1008 —
this is the precedent that makes it an omission rather than a design.)

## Not applicable

`round-trip` (a read), `conflict`, `notfound` (no identifier in the route), `ownership` (the collector is
instance-wide: a 404 belongs to the site's address space, which no organisation owns a slice of),
`feature-gate`, `locale`, `ratelimit` (tier `authenticated-read`, derived from the auth class and the
method and asserted centrally by `test/unit/rate-limit-tiers.test.ts`).

| #   | Given / When                                                               | Then                                                                            | Class              |
| --- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------ |
| S1  | three paths with 9, 1 and 4 hits                                           | 200; 9, 4, 1 in that order; `total` 3, `page` 1, `pageSize` 20                  | happy · list       |
| S2  | an instance that has collected nothing                                     | 200 `{ notFoundPaths: [], total: 0, page: 1, pageSize: 20 }` — not a 404        | list               |
| S3  | three paths, `?page=1&pageSize=2` then `?page=2&pageSize=2`                | 2 then 1, no row on both pages; `total` stays 3                                 | list               |
| S4  | one dismissed and one live path, default then `?dismissed=true`            | the live one, then the dismissed one — the queue and the review, one endpoint   | list               |
| S5  | `?search=` a fragment in the case the operator saw it                      | 200 with the row, the term lower-cased to match the stored path                 | list               |
| S6  | `?sort=lastSeenAt` on paths seen at different times                        | 200 oldest first; the `-` form reverses it                                      | list               |
| S7  | `?page=0` · `?pageSize=101` · `?sort=bogus` · `?nope=1`                    | 400 `REQUEST_VALIDATION` naming each — the unknown key is refused, not ignored  | validation         |
| S8  | the cap lowered, then a flood of once-hit paths and one busy one           | the busy path and the dismissed path survive; the scanner output is what leaves | list · edge        |
| S9  | a request carrying an address, a user agent and a referrer, then this read | the body carries the referrer and neither of the other two                      | pii                |
| S10 | an admin lacking `content:manage`, then a customer, then no cookie         | 403 `FORBIDDEN`, 403, then 401 `UNAUTHORIZED` with no `details.fields`          | forbidden · unauth |

## 🔴 S9 is asserting a presence as well as an absence

The referrer IS kept, deliberately — it is a page, not a person, and it is the single most useful thing
for working out why a dead URL is being requested. So S9 cannot be written as "the body contains nothing
from the request": it has to name the two things that must not survive and the one that must. An
assertion that only checked for absence would pass just as happily against a collector that had quietly
stopped storing referrers, which is a regression nobody would notice until they needed one.
