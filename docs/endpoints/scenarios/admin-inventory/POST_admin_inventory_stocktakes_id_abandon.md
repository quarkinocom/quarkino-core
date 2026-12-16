---
id: POST /admin/inventory/stocktakes/{id}/abandon
auth: admin
feature: "—"
permission: stocktake.edit
test: test/endpoint/admin/stocktakes.test.ts
dependsOn:
  - POST /admin/inventory/stocktakes
settings: []
i18n: n/a
notes: "Closes it without adjusting anything."
---

# POST /admin/inventory/stocktakes/{id}/abandon — scenarios

- **Auth:** admin · **Permission:** `stocktake.edit`
- **Test:** `test/endpoint/admin/stocktakes.test.ts`

Walks away from a count. Nothing is adjusted, and the document stays.

| #   | Given / When                             | Then                                                                                | Class     |
| --- | ---------------------------------------- | ----------------------------------------------------------------------------------- | --------- |
| S1  | an open one with a line that disagrees   | 200 `ABANDONED`, closed by the caller; the stock unchanged and no movement; audited | happy 200 |
| S2  | a closed one                             | 409 `inventory.stocktake_not_open`                                                  | conflict  |
| S3  | an id nobody has                         | 404                                                                                 | notfound  |
| S4  | a guest; an admin without the permission | 401; 403                                                                            | 🔒 authz  |
| S5  | 🔒 an operator of another organisation   | 404 `inventory.stocktake_not_found`, and nothing is written                         | ownership |

**Not applicable:** `validation` (no body), `locale`.
