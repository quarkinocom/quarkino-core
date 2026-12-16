---
id: GET /me/orders/{id}/claims
auth: user
feature: "—"
test: test/endpoint/returns/claims.test.ts
dependsOn:
  - GET /me/orders/{id}
  - POST /auth/otp/verify
settings: []
i18n: n/a
notes: "Another customer's order is a 404 compared byte for byte against an id that never existed — a 403 would confirm the order is real."
---

# GET /me/orders/{id}/claims — scenarios

- **Auth:** user · **Permission:** none beyond owning the order
- **Test:** `test/endpoint/returns/claims.test.ts`

## 🔴 "Both answer 404" is not the assertion

The order id comes from the caller, and a 403 would confirm the order exists — a cross-customer read
by another name. Two responses that happen to agree today are not two that must agree: a later change
adding a reason to one of them ("that order is not yours", which reads as helpfulness) turns an
ownership boundary into an id oracle, and a test asserting `404` twice would not notice.

So S2 compares the bodies. Removing the owner check from `ownedOrder` reddens it, and reddens the
same comparison on the raise route — two scenarios, one guard, which is worth knowing when reading
the sabotage log: those two reds are one finding, not two.

## The empty set is a 200

An order with no returns against it answers an empty list, not a 404. A 404 there would be
indistinguishable from the ownership refusal, which is the one place on this surface where the two
must **not** look alike: the customer owns this order and is entitled to know nothing has been raised
on it.

## Scenarios

| #   | Given / When                                                    | Then                                                                                                         | Class     |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------- |
| S1  | An order with no claims, then one claim raised against it       | 200 with an empty array, then 200 with that claim, carrying the id the raise returned and the order's own id | happy     |
| S2  | 🔴 Another customer's order, and an order id that never existed | 404 for both, byte-identical, while a claim demonstrably exists on the first                                 | ownership |
| S3  | No session                                                      | 401                                                                                                          | unauth    |

**Not applicable.** `validation` — the only input is a path parameter, bounded by
`orderIdParamsSchema`; there is no body and no querystring. `notfound` is folded into S2, because
asserting it separately is what the comparison exists to prevent. `round-trip` — a read; it is the
read half of the raise route's round trip. `conflict` — no write. `forbidden` — there is no 403 on
this surface, on purpose. `feature-gate` — not behind a flag. `locale` — the claim carries a state
key the storefront localises rather than a message. `list` — the claims against one order, bounded by
how many lines that order has, and unpaginated. `pii` — the rows are the caller's own claims about
their own order. `ratelimit` — not metered.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
