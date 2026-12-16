---
id: PUT /admin/orders/drafts/{id}/shipping
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk.test.ts
dependsOn: ["PUT /admin/orders/drafts/{id}/address"]
settings: [shipping_active, shipping_allowed_methods]
i18n: error messages only
notes: "The refusal of an unofferable method is asserted with the draft's stored method and fee, because 'nothing is stored' is the half a status assertion cannot see."
---

# PUT /admin/orders/drafts/{id}/shipping — choosing the courier

- **Tier:** 3 · **Auth:** admin (`order_desk.edit`)
- **Test:** `test/endpoint/admin/order-desk.test.ts`

## The method is validated by composing with it

The shop's `shipping_active` and `shipping_allowed_methods` rules run and the real offers are
re-quoted for this destination and this basket, so an unofferable method is refused with the same
keyed error checkout raises. That is the design's claim, and the reason it matters is that a second
validator would drift from the storefront's.

S2 asserts the refusal **and** that the draft's `shippingMethodId` and `shippingCents` are exactly
what they were. A method that was rejected after being stored would satisfy a status-only assertion
while leaving the operator's screen showing a courier the shop cannot use.

The status class is deliberately a set here rather than a single number: the refusal can arrive from
the schema, the lookup or the quote, and which one answers first is not this endpoint's contract.
What is its contract is that nothing was written.

## The slot is booked at finalisation, not here

`test/integration/order-desk-shipping.test.ts` proves it — "a selected slot is not booked until
finalisation", because booking on selection lets a week-old abandoned draft hold Saturday morning.
Referenced, not repeated; the finalise document carries the other half.

| #   | Given / When                                | Then                                            | Class                 |
| --- | ------------------------------------------- | ----------------------------------------------- | --------------------- |
| S1  | an addressed draft and the offered courier  | 200; `shippingCents` is the rate, 1500          | happy + round-trip    |
| S2  | a method key the shop does not offer        | refused; method and fee unchanged on the row    | validation            |
| S3  | an empty body                               | 400, `details.fields` naming `shippingMethodId` | validation            |
| S4  | no `If-Match`; an unknown draft             | 400; 404                                        | validation + notfound |
| S5  | no cookie; a garbage token; `orders:manage` | 401, 401, 403                                   | unauth + forbidden    |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.
