---
id: GET /me/addresses/
auth: user
feature: "—"
test: test/endpoint/account/addresses.test.ts
dependsOn:
  - POST /me/addresses/
settings: []
i18n: n/a
notes: "The default sorts first because this list IS what checkout prefills from."
---

# GET /me/addresses/ — scenarios

- **Auth:** user
- **Depends on:** `POST /me/addresses/`
- **Test:** `test/endpoint/account/addresses.test.ts`

## The order is the contract, not a convenience

`findAddressesForUserPage` sorts `isDefault desc, updatedAt desc`, and checkout prefills from the
head of this list. A change to the sort is therefore a change to which address a customer's order
ships to by default, which is not what a sort usually is. S1 asserts the default is first, by id.

## Scoping is in the query, and the total has to be scoped too

`where` is built as `{ ...filter, userId }` — the caller's id is spread **last**, so a filter
arriving from the query string cannot overwrite it. The count runs in the same transaction against
the same `where`, which is the half a scoping bug survives: a list that returns no rows but a total
of four has told the caller how many addresses somebody else has. S3 asserts both.

## What the row does not carry

`toAddressDTO` builds the DTO field by field, so `userId`, `createdAt` and `updatedAt` stay behind.
The response schema names the same fields and does not open `additionalProperties`, so there are two
layers here and the exact-key-set assertion is what catches the schema — the same measurement as
`GET /me/profile`, and for the same reason.

| #   | Given / When                                                                                 | Then                                                                                                                                                                                                  | Class      |
| --- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | two addresses, the second promoted                                                           | 200; the default is first; `total`, `page`, `pageSize` present                                                                                                                                        | happy      |
| S2  | a **different** input: an empty book                                                         | 200 `{ addresses: [], total: 0 }`                                                                                                                                                                     | list       |
| S3  | 🔴 A lists while B has an address                                                            | no rows **and** `total: 0` — the count is scoped, not just the page                                                                                                                                   | ownership  |
| S4  | `?page=1&pageSize=1`, then `?page=99`                                                        | one row with `total: 2`; then an empty page                                                                                                                                                           | list       |
| S5  | `?sort=createdAt`                                                                            | oldest first — the contract's sort is applied, not ignored                                                                                                                                            | list       |
| S6  | `?nonsense=1`, then `?sort=zip`                                                              | 400 both — the query is closed and the sort allow-list is real                                                                                                                                        | validation |
| S7  | no credentials, then a garbage bearer token                                                  | 401 both times                                                                                                                                                                                        | unauth     |
| S8  | 🔴 any row                                                                                   | the exact key set; no `userId`, no timestamps                                                                                                                                                         | pii        |
| S9  | an address with a place, one with text alone, one whose place is a province; `fa`, then `en` | `cityName` and `provinceName` in the reader's language, null for what the place does not say; `city` and `province` as stored; five rows cost the statements one does (`address-place-names.test.ts`) | locale     |

**Not applicable:** `forbidden` (no capability sits above a person's own address book), `notfound`
(the route addresses the caller), `round-trip` (read-only), `conflict`, `feature-gate`, `locale` (an
address is stored as typed and served as typed), `ratelimit` (app default).
