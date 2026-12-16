---
id: GET /admin/wallet/top-up-products/{key}
auth: admin
feature: wallet
test: test/endpoint/admin/wallet-top-up-products.test.ts
dependsOn:
  - POST /admin/wallet/top-up-products/
settings: []
i18n: n/a
notes: "One product by its key."
---

# GET /admin/wallet/top-up-products/{key} — scenarios

- **Auth:** admin (`wallet_top_up_products.view`) · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallet-top-up-products.test.ts`

| #   | Given / When                                   | Then                                       | Class                 |
| --- | ---------------------------------------------- | ------------------------------------------ | --------------------- |
| S1  | an existing product                            | 200 with the product                       | happy                 |
| S2  | an unknown key; a malformed key                | 404 `wallet.top_up_product_not_found`; 400 | notfound + validation |
| S3  | no session; an admin without `settings:manage` | 401; 403                                   | unauth + forbidden    |

**Not applicable:** `conflict`, `round-trip` (a read), `ownership`, `list`, `locale`, `pii`.
