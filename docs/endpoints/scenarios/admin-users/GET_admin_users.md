---
id: GET /admin/users/
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users.test.ts
dependsOn:
  - POST /admin/users/
settings: []
i18n: n/a
notes: "The filter narrows `total` as well as the rows — a count over a different population is #531's shape."
---

# GET /admin/users/ — scenarios

**Labels (F-230).** `?label=<key>` keeps only the records carrying that label, inside what the operator could already see; a label that does not exist matches nothing, and one kept for other operators narrows as any other does (#356).

- **Tier:** 4 · **Auth:** admin (`users.list` ← `users:manage`) · **p95:** 45 ms over 2,000 accounts
- **Test:** `test/endpoint/admin/admin-users.test.ts`

## Every row here is somebody

That is the whole reason this bundle's weight sits in the `pii` class rather than in the happy paths.
The existing integration coverage checks one key (`never leaks passwordHash in the list`); S1 asserts
`expectNoPii` over the **whole body at every depth**, because a leak that arrived nested or under a
different name would pass a key-by-key check.

What that test is really watching is worth stating, since it was learned by breaking it: **the guard
is the response schema, not the mapper.** Fastify serialises through `adminUserListResponseSchema` and
drops what the schema does not declare, so a mapper that returned a password hash left the assertion
green. See `GET /admin/users/{id}` and #815.

## The count and the rows describe the same population

`listUsers` builds one `where` and hands it to both `findMany` and `count`, under an `AND` rather than
a spread — `#694`'s rule, and the comment in the repository says which fragment would otherwise go
missing: `deletedAt: null`, the one that keeps tombstones out of an operator's grid.

S3 asserts the property that a count computed over a different set would violate. S4 asserts the
tombstone half of it from the other side: an erased account has left the directory entirely, by id and
by name.

Sorting, date-range bounding and the `q` search are `test/integration/admin-users.test.ts`'s subject
and are not repeated here. `q` also matches a phone number by its last four digits or more (M81
T81.19): `test/integration/user-phone-search.test.ts`.

| #   | Given / When                                     | Then                                                                            | Class     |
| --- | ------------------------------------------------ | ------------------------------------------------------------------------------- | --------- |
| S1  | one customer with a name                         | 200; the row carries what an operator acts on, and `expectNoPii` at every depth | happy     |
| S2  | three customers, `pageSize=2`, both pages        | `total` is 4 on both; the pages are disjoint                                    | list      |
| S3  | `role=CUSTOMER` with two customers and one admin | `total` is **2** — the filter narrows the count, not only the rows              | list      |
| S4  | an account that has been erased                  | absent from the body by id **and** by name                                      | list      |
| S5  | an admin without `users:manage`, then a customer | 403 both times                                                                  | forbidden |
| S6  | no cookie, then a garbage token                  | 401 both times                                                                  | unauth    |

**Not applicable:** `validation`, `round-trip`, `conflict` (read-only), `notfound` (no path
parameter), `ownership` (an operator administers every account, not their own), `feature-gate`,
`ratelimit` (the admin default — the metered ceiling is on the export, one document over).
