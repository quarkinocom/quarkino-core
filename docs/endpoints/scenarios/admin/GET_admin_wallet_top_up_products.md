---
id: GET /admin/wallet/top-up-products/
auth: admin
feature: wallet
test: test/endpoint/admin/wallet-top-up-products.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Lists every product, on sale or not; providerAvailable says whether a purchase could be verified now."
---

# GET /admin/wallet/top-up-products — scenarios

- **Auth:** admin (`wallet_top_up_products.list`) · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallet-top-up-products.test.ts`

Every product, switched on or not, including one whose receipt provider no composed module declares
(`providerAvailable: false`): the panel is where an operator finds out why a product is not on sale.
Sorted by `sortOrder` then `key` unless asked otherwise; `key`, `sortOrder`, `priceMinor`,
`createdAt` and `updatedAt` are sortable.

| #   | Given / When                                                                | Then                                                                                                  | Class              |
| --- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | three products, one on an unknown provider; then a page                     | 200 in the operator's order; `providerAvailable`; the page meta                                       | happy + list       |
| S4  | a module that connects a store, beside the core's own that nobody connected | `receiptProviders` names both, `ready` true and false; the wallet's empty provider is left out (#222) | happy              |
| S2  | an unknown sort; a stray query                                              | 400 each                                                                                              | validation         |
| S3  | no session; an admin without `settings:manage`                              | 401; 403                                                                                              | unauth + forbidden |

**Not applicable:** `notfound`, `conflict`, `round-trip` (a read), `ownership`, `locale`, `pii`.
