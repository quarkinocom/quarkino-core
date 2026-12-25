---
id: PATCH /admin/gift-packaging/{id}
auth: admin
feature: cart
test: test/endpoint/admin/gift-packaging.test.ts
dependsOn: [POST /admin/gift-packaging/]
settings: []
i18n: error messages only
notes: "Any field; `prices`, when sent, replaces the list. A basket that chose an option now switched off or unpriced in its currency loses the choice on its next read, and is told. Orders keep the name and price they were placed with. Audited."
---

# PATCH /admin/gift-packaging/{id} — change a price, or stop offering one

- **Tier:** 4 · **Auth:** admin (`shipping.edit` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/gift-packaging.test.ts`

## Prices are replaced, not merged

A list of prices sent is the whole list: a currency left out is no longer priced, and the option is no
longer offered in it. This is the shape the screen edits (one row per currency), and it keeps a
removal from needing a second call.

The baskets read the options on every read, so an edit reaches them at once: a new price is charged, a
switched-off option or a currency no longer priced drops the choice (`giftPackagingDropped`, told once;
see `POST /cart/gift`). An order placed already keeps its packaging line as it was.

| #   | Given / When                                      | Then                                                                                 | Class              |
| --- | ------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| S3  | `isActive: false` and a USD price on a EUR option | 200; `prices` is USD alone, `missingCurrencies: ["EUR"]`; the stored prices the same | happy + round-trip |
| S3  | an unknown id                                     | 404 `NOT_FOUND`                                                                      | notfound           |
| S3  | an empty body                                     | 400 `REQUEST_VALIDATION`                                                             | validation         |

**Not applicable:** `conflict` (the key is told at create, the same check), `list`, `locale`, `pii`,
`ratelimit`, `unauth` and `forbidden` (the router's, S5 of the file), `ownership`, `feature-gate`.
