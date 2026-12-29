---
id: PUT /admin/orders/drafts/{id}/address
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk.test.ts
dependsOn: [POST /admin/orders/drafts]
settings: []
i18n: error messages only
notes: "The destination is a tax input, so the round-trip is asserted on the tax snapshot rather than on the stored address."
---

# PUT /admin/orders/drafts/{id}/address — where the draft is going

- **Tier:** 3 · **Auth:** admin (`order_desk.edit`)
- **Test:** `test/endpoint/admin/order-desk.test.ts`

## Setting an address is a pricing event

"Tax is re-resolved against the new destination, so reverse charge, an export or another zone's rate
can change with it — the whole order recomputes, not the address." S1 therefore reads the **tax
snapshot's place of supply** back rather than the address column: storing the address and failing to
re-resolve is the failure worth excluding, and a test that read back what it wrote could not see it.

`test/integration/order-desk-shipping.test.ts` proves the consequences — a destination change
re-resolving tax, an all-digital draft needing no address at all. Referenced, not repeated.

## Clearing is a real operation, not the absence of one

`address: null` is an explicit, documented value, which is why S2 exists. An endpoint whose "clear"
path is untested tends to acquire one that 400s on `null` the first time somebody tightens the schema.

| #   | Given / When                                | Then                                            | Class                 |
| --- | ------------------------------------------- | ----------------------------------------------- | --------------------- |
| S1  | a full Italian address                      | 200; the tax snapshot's place of supply is `IT` | happy + round-trip    |
| S2  | `address: null` on a draft that had one     | 200 — clearing is a supported input             | happy                 |
| S3  | an address with only a city                 | 400 `REQUEST_VALIDATION`                        | validation            |
| S4  | `countryCode: "ITA"`                        | 400 — two letters, and the schema says so       | validation            |
| S5  | no `If-Match`; an unknown draft             | 400; 404                                        | validation + notfound |
| S6  | no cookie; a garbage token; `orders:manage` | 401, 401, 403                                   | unauth + forbidden    |

## A map pin and a second phone (#66)

Held in `test/endpoint/checkout/address-location.test.ts`.

| #   | Given / When                                      | Then                                                                | Class        |
| --- | ------------------------------------------------- | ------------------------------------------------------------------- | ------------ |
| L8  | half a pin; then a whole one with a second number | 422 by the missing half; 200, on the draft and on the order as read | `validation` |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`, `conflict`
(the version conflict is asserted once, on the lines endpoint, where the two layers are separated).
