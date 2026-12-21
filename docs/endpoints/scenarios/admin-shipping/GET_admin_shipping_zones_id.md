---
id: GET /admin/shipping/zones/{id}
auth: admin
feature: "—"
permission: shipping.view
test: test/endpoint/admin/shipping-zones-and-rates.test.ts
dependsOn:
  - POST /admin/shipping/zones
settings: []
i18n: error messages only
notes: "One zone, and how many rates go with it if it is deleted (#93)."
---

# GET /admin/shipping/zones/{id} — scenarios

- **Auth:** admin · **Permission:** `shipping.view`
- **Test:** `test/endpoint/admin/shipping-zones-and-rates.test.ts`

A deep link opens one zone without paging through the list, and a confirmation can say what a deletion takes: `uses.rates` is counted, not estimated.

| #   | Given / When                                  | Then                                               | Class     |
| --- | --------------------------------------------- | -------------------------------------------------- | --------- |
| S1  | a zone with one rate                          | 200; the row the list answers, and `uses.rates: 1` | happy 200 |
| S2  | an id nobody has                              | 404 `shipping.zone_not_found`                      | notfound  |
| S3  | no cookie; an admin without `shipping:manage` | 401; 403                                           | 🔒 authz  |

**Not applicable:** `validation` (any string is a legal id), `conflict`, `list`, `ownership` (zones, methods and rates belong to the instance), `locale`.
