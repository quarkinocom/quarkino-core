---
id: GET /admin/shipping/rates/{id}
auth: admin
feature: "—"
permission: shipping.view
test: test/endpoint/admin/shipping-zones-and-rates.test.ts
dependsOn:
  - POST /admin/shipping/rates
settings: []
i18n: error messages only
notes: "One fee, with whether its currency can still be quoted (#93)."
---

# GET /admin/shipping/rates/{id} — scenarios

- **Auth:** admin · **Permission:** `shipping.view`
- **Test:** `test/endpoint/admin/shipping-zones-and-rates.test.ts`

The row the list answers, by its id.

| #   | Given / When                                  | Then                                                       | Class     |
| --- | --------------------------------------------- | ---------------------------------------------------------- | --------- |
| S1  | a stored rate                                 | 200; the row the list answers, `currencyQuotable` included | happy 200 |
| S2  | an id nobody has                              | 404 `shipping.rate_not_found`                              | notfound  |
| S3  | no cookie; an admin without `shipping:manage` | 401; 403                                                   | 🔒 authz  |

**Not applicable:** `validation` (any string is a legal id), `conflict`, `list`, `ownership` (zones, methods and rates belong to the instance), `locale`.
