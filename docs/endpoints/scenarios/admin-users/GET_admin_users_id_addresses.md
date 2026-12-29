---
id: GET /admin/users/{id}/addresses
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users-privileged.test.ts
dependsOn:
  - GET /admin/users/{id}
settings: []
i18n: n/a
notes: "The default comes first, so a panel does not have to sort to show the one that matters."
---

# GET /admin/users/{id}/addresses — the customer's address book

- **Tier:** 4 · **Auth:** admin (`users.view` ← `users:manage`) · **p95:** 21 ms
- **Test:** `test/endpoint/admin/admin-users-privileged.test.ts`

## The order is part of the contract

`isDefault desc, createdAt asc`. An operator opening somebody's address book is almost always looking
for the one an order would ship to, so the default is first and a panel does not have to sort to show
the thing that matters. Asserted as an exact sequence rather than as a set.

## What `expectNoPii` is doing on an endpoint that exists to show a home address

Not protecting the address — that is the payload. It is watching what a row built from a Prisma record
might drag along beside it, which is the same guard every read in this bundle carries and, as #815
records, is really a check on the response schema rather than on the mapper.

## An account with no addresses is an empty page

Not a 404. The account exists; its address book is empty, and those are different answers. The 404 is
reserved for an account that is not there, which S4 covers.

| #   | Given / When                                      | Then                                             | Class              |
| --- | ------------------------------------------------- | ------------------------------------------------ | ------------------ |
| S1  | a default and a non-default address               | 200; the **default first**, with the page meta   | happy + list       |
| S2  | 🔴 the whole body                                 | no credential key at any depth, and no `$argon2` | pii                |
| S3  | an account with no addresses                      | 200 with an empty page — not a 404               | list               |
| S4  | an unknown account, a weak admin, then no session | 404, 403, 401                                    | unauth + forbidden |

## A map pin and a second phone (#66)

Held in `test/endpoint/checkout/address-location.test.ts`.

| #   | Given / When                                  | Then                | Class   |
| --- | --------------------------------------------- | ------------------- | ------- |
| L8  | a saved address with a pin and a second phone | both are in the row | `happy` |

**Not applicable:** `validation`, `round-trip`, `conflict` (read-only), `ownership` (an operator reads
every account's book; the ownership rule is on the delete, one document over), `locale`,
`feature-gate`, `ratelimit`.
