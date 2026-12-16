---
id: GET /admin/links/checks
auth: admin
feature: "—"
test: test/endpoint/admin/link-check.test.ts
dependsOn:
  - POST /admin/links/checks
settings: []
i18n: n/a
notes: "Nothing to sort or filter by, deliberately — and the querystring is closed, so a filter key is refused."
---

# GET /admin/links/checks — scenarios

- **Auth:** admin · **Permission:** `links.list` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/link-check.test.ts`

## Paginated because runs are kept, not because the list is long today

Nothing deletes a link check by a clock: the value of a check is entirely comparative, so the runs are
retained and this list grows for as long as the instance does. That is the shape
`list-pagination-contract.test.ts` exists to catch, and the schema carries `total`/`page`/`pageSize`
for it.

There is deliberately **nothing to sort or filter by**. A run has no attribute an operator would
search on — it is theirs, it is dated, and the newest is the one that matters. The querystring is
closed, so `?outcome=BROKEN` (the filter that belongs to the _results_ endpoint one level down) is a
400 rather than a silently ignored parameter. A closed schema reads as an omission unless something
asserts it, which is why S4 does.

## 🔴 This endpoint had no test at all, and the registry could not say so

Before this bundle the 465-line suite beside it covered the service and three of the four endpoints;
the run list was not touched, and nothing noticed. `_meta/conventions.test.ts` reads a file's
endpoints out of its `describe` titles, splits on an em dash, and `continue`s past a file whose titles
do not parse. The existing titles are `AC 7 — operator-triggered, on the queue` and siblings: real
text, a real em dash, and no endpoint — so the file claimed nothing, all four endpoints showed as
untested in the inventory, and the round-trip rule that applies to a file naming a write endpoint
never applied to it.

The fix is in the titles, not in the registry: the describes added by this bundle name the endpoints,
which makes the whole file legible to the registry.

## The organisation boundary is in the WHERE

`whereForOrg(orgScope, organizationId)` narrows the query rather than filtering the result. Dropping
it reddens S5 — and S5 asserts over the **whole serialised body**, not just the ids it compares,
because a list of one passes an equality check while a second entry sits under a key nobody looked at.

| #   | Given / When                                               | Then                                                                          | Class              |
| --- | ---------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------ |
| S1  | two runs with different creation times                     | 200; newest first; `total` 2, `page` 1, `pageSize` 20                         | happy · list       |
| S2  | an instance that has never run one                         | 200 `{ runs: [], total: 0, page: 1, pageSize: 20 }` — not a 404               | list               |
| S3  | three runs, `?page=1&pageSize=2` then `?page=2&pageSize=2` | 2 then 1; `total` stays 3 on both pages                                       | list               |
| S4  | `?page=0` · `?pageSize=101` · `?outcome=BROKEN`            | 400 naming `page` / `pageSize`; the unknown key is refused, not ignored       | validation         |
| S5  | a run in another organisation                              | 200 with only this organisation's run, and the other's id nowhere in the body | ownership          |
| S6  | one run, body read as raw text                             | the eleven declared fields exactly; no `organizationId`, no requester id      | pii                |
| S7  | an admin without `content:manage`, then no cookie          | 403 `FORBIDDEN`, then 401 `UNAUTHORIZED`                                      | forbidden · unauth |

**Not applicable.** `round-trip` (a read), `conflict`, `notfound` (no identifier in the route),
`feature-gate`, `locale`, `ratelimit` (a paginated read of the caller's own organisation's rows).

## 🔴 S6 is holding a schema, not a mapper

`listLinkCheckRuns` returns the Prisma rows **whole** — `organizationId`, `requestedById`, `updatedAt`
and all. What removes them is `linkCheckRunListResponseSchema` declaring the eleven properties it
declares. So the sabotage that reddens S6 is a _schema_ sabotage, and the identical assertion over a
response declaring `additionalProperties: true` would be holding the mapper instead. Nothing in the
test says which one you have written, which is why this document does.
