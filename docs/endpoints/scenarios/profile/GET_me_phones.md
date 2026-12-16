---
id: GET /me/phones/
auth: user
feature: "—"
test: test/endpoint/account/user-phones.test.ts
dependsOn:
  - POST /me/phones/
settings: []
i18n: n/a
notes: "Paginated deliberately — nothing bounds how many numbers an account can accumulate."
---

# GET /me/phones/ — scenarios

- **Auth:** user
- **Depends on:** `POST /me/phones/`
- **Test:** `test/endpoint/account/user-phones.test.ts`

## Identity is not contact, and this list is the contact side

`User.phone` is the instance-unique OTP login identifier. `UserPhone.number` is contact data,
unique only per `(userId, number)`, and two people may hold the same one — a household landline is
the case M54 was raised for, because before it the second person's save failed on a form that never
mentioned phone numbers. Everything in this list is the second kind, and nothing here reads or
writes the first.

## It paginates, and the argument is recorded in the schema file

The first draft asked for an exemption: a person's numbers are a handful, and paging three rows
reads as ceremony. The pagination guard refused, and it was right — every exemption on that list is
bounded by **code** (a registry, a closed vocabulary, a schema cap), and this list is bounded by
nothing at all. "People will not do that" is not a bound.

## The total is scoped, not just the rows

A list that returns none of a stranger's rows but counts them has still told the caller how many
numbers that stranger holds. The count and the rows share one `where`, and S2 asserts both.

## `number` is not sortable, on purpose

Ordering a person's contacts by their number orders them by country code, which means nothing. It is
refused by the sort allow-list — and an allow-list that accepts anything is not one, which is why
the refusal has its own scenario rather than being assumed.

| #   | Given / When                                    | Then                                                            | Class      |
| --- | ----------------------------------------------- | --------------------------------------------------------------- | ---------- |
| S1  | one saved number                                | 200; the exact row key set; `total`, `page`, `pageSize` present | happy      |
| S2  | 🔴 a stranger lists while somebody has a number | no rows **and** `total: 0`                                      | ownership  |
| S3  | `?page=1&pageSize=1`, then `?page=99`           | one row with `total: 2`; then an empty page                     | list       |
| S4  | 🔴 `?sort=number`, then `?nonsense=1`           | 400 both — the allow-list and the closed query are real         | validation |
| S5  | a garbage token                                 | 401, as with no token at all                                    | unauth     |

**Also covered, in the criterion-shaped block above it:** a person with no numbers reading an empty
page rather than a 404, the primary sorting first, and an unauthenticated caller on every verb.

**Not applicable:** `forbidden` (no capability sits above a person's own contacts), `notfound` (the
route addresses the caller), `round-trip` (read-only), `conflict`, `feature-gate`, `locale`,
`ratelimit` (app default).
