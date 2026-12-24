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
removal takes nothing from an order. A basket that had chosen it loses the choice (the row cascades)
and is charged nothing.

| #   | Given / When           | Then                                                             | Class              |
| --- | ---------------------- | ---------------------------------------------------------------- | ------------------ |
| S4  | an option with a price | 200 with the option; option and prices gone; a read of it is 404 | happy + round-trip |

**Not applicable:** `validation` (an id is the only input), `conflict`, `list`, `locale`, `pii`,
`ratelimit`, `notfound` (S4's read after), `unauth` and `forbidden` (the router's, S5 of the file),
`ownership`, `feature-gate`.
