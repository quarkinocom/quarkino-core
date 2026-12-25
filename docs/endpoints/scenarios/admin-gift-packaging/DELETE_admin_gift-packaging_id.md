---
id: DELETE /admin/gift-packaging/{id}
auth: admin
feature: cart
test: test/endpoint/admin/gift-packaging.test.ts
dependsOn: [POST /admin/gift-packaging/]
settings: []
i18n: error messages only
notes: "200 with the option as it was; its prices and the baskets' choices of it go with it. Orders keep their packaging line, which names it by text. Audited."
---

# DELETE /admin/gift-packaging/{id} — remove a wrapping

- **Tier:** 4 · **Auth:** admin (`shipping.destroy` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/gift-packaging.test.ts`

An order does not point at the option: its packaging line carries the name and the key as text, so a
removal takes nothing from an order.

## 🔴 A basket that chose it is not moved to another option

The choice rows cascade with the option. A basket left with its flag on and no choice would read as
`giftPackaging: true` alone does, "wrap it in the first option offered", and be charged for a
wrapping nobody chose. So the delete turns the flag off in those baskets, in the same transaction and
before the rows that name them go. The basket is charged nothing; its next read does not say why, as
the row that named the option is gone (an option switched off instead says so, see `PATCH`).

| #   | Given / When                                                           | Then                                                                                                           | Class              |
| --- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------ |
| S4  | an option with a price                                                 | 200 with the option; option and prices gone; a read of it is 404                                               | happy + round-trip |
| S6  | 🔴 a basket chose the box; a ribbon is offered too; the box is deleted | the basket's wrapping is off, nothing charged, not the ribbon (`test/endpoint/cart/gift-packaging.test.ts` S6) | round-trip         |

**Not applicable:** `validation` (an id is the only input), `conflict`, `list`, `locale`, `pii`,
`ratelimit`, `notfound` (S4's read after), `unauth` and `forbidden` (the router's, S5 of the file),
`ownership`, `feature-gate`.
