---
id: PUT /admin/orders/drafts/{id}/lines/{lineId}/price
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-judgement.test.ts
dependsOn: ["POST /admin/orders/drafts/{id}/lines"]
settings: []
i18n: error messages only
notes: "Both prices survive on the row — the asked and the agreed — or 'what did we discount, and from what' is unanswerable."
---

# PUT /admin/orders/drafts/{id}/lines/{lineId}/price — a price agreed once

- **Tier:** 3 · **Auth:** admin (`order_desk.edit`, and `order_desk.discounts.create` for the money)
- **Test:** `test/endpoint/admin/order-desk-judgement.test.ts`

## The catalogue price is not overwritten, and that is the assertion

An override does not replace `unitPriceCents`; it sets `overriddenUnitPriceCents` beside it. S1
asserts **both** columns and the operator id, because a test that read back only the charged price
would pass against an implementation that overwrote the catalogue figure — and the pair is what makes
a later "what did we give away" query answerable at all.

`null` puts the catalogue price back, which is a real operation rather than the absence of one, so S2
exists for the same reason the address endpoint's clear path does.

## Scope, again, is the guard

S4 prices a line belonging to **another** draft and asserts the refusal **and** that the other line is
untouched. Same shape as the line delete next door, and the same reason: a 404 that had already
written is the worse failure.

| #   | Given / When                                  | Then                                                            | Class               |
| --- | --------------------------------------------- | --------------------------------------------------------------- | ------------------- |
| S1  | `{ unitPriceCents: 80000, reason }` on 100000 | 200; overridden 80000, catalogue 100000, `overrideBy` the admin | happy + round-trip  |
| S2  | `{ unitPriceCents: null }`                    | 200; the override is gone, the catalogue price stands           | happy               |
| S3  | a negative price; no price at all             | 400 both                                                        | validation          |
| S4  | a line id from another draft                  | 404; that line is unchanged                                     | notfound            |
| S5  | no `If-Match`; the actors                     | 400; 401; 403                                                   | validation + unauth |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`, `conflict`.
