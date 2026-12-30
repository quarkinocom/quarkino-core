---
id: GET /admin/orders/drafts/lookup/customers/{userId}/addresses
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-lookups.test.ts
dependsOn: [GET /admin/orders/drafts/lookup/customers]
settings: []
i18n: error messages only
notes: "🔴 A customer with no addresses and a customer who does not exist answer identically. Scoping was asserted; this was not, and they are different claims."
---

# GET /admin/orders/drafts/lookup/customers/{userId}/addresses — their addresses

- **Tier:** 2 · **Auth:** admin (`order_desk.view`)
- **Test:** `test/endpoint/admin/order-desk-lookups.test.ts`

## 🔴 The two silences have to be the same silence

The existing coverage asserts that the list returns only that customer's addresses. That is
**scoping**, and it is a different claim from this criterion's: scoping stops operator A reading
customer B's rows, and this stops **any** operator using the endpoint to ask whether an account
exists at all.

S2 asks for a real customer who has no addresses and for a `userId` that is not anybody, and asserts
the two responses are **equal** — status and body. A 200-with-`[]` for one and a 404 for the other
would make this an account-enumeration oracle sitting behind a capability every desk clerk holds, and
no test of scoping would ever notice.

The behaviour is correct and documented at the service: `listCustomerAddresses` says so in its own
docblock. Making it 404 on an unknown id turns S2 red, which is the point of writing it down as a
scenario rather than trusting the comment.

| #   | Given / When                                      | Then                                                                            | Class              |
| --- | ------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------ |
| S1  | two customers with one address each               | 200; only the asked-for customer's address                                      | happy + ownership  |
| S2  | 🔴 a customer with none, and an id that is nobody | identical: both 200, both `{ addresses: [] }`                                   | ownership          |
| S3  | no cookie; a garbage token; `orders:manage`       | 401, 401, 403                                                                   | unauth + forbidden |
| S4  | an address that names a place, read in Persian    | its `divisionId`, `cityName` and `provinceName` (`address-place-names.test.ts`) | locale             |

## A map pin and a second phone (#66)

Held in `test/endpoint/checkout/address-location.test.ts`.

| #   | Given / When                                  | Then                | Class   |
| --- | --------------------------------------------- | ------------------- | ------- |
| L8  | a saved address with a pin and a second phone | both are in the row | `happy` |

**Not applicable:** `validation` (an unconstrained path parameter is the only input), `notfound` —
deliberately, and S2 is the scenario that says so — `round-trip` (a read), `conflict`, `list`,
`feature-gate`, `locale`, `pii` (an address is what was asked for), `ratelimit` (this one is not
limited; the two searches are).
