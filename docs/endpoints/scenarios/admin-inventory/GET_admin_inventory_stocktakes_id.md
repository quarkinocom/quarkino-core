---
id: GET /admin/inventory/stocktakes/{id}
auth: admin
feature: "—"
permission: stocktake.view
test: test/endpoint/admin/stocktakes.test.ts
dependsOn:
  - POST /admin/inventory/stocktakes
settings: []
i18n: n/a
notes: "The document and how far the count has got."
---

# GET /admin/inventory/stocktakes/{id} — scenarios

- **Auth:** admin · **Permission:** `stocktake.view`
- **Test:** `test/endpoint/admin/stocktakes.test.ts`

The document: who opened and closed it, and how far the count has got. Its lines are `GET /admin/inventory/stocktakes/{id}/lines`.

| #   | Given / When                             | Then                                                        | Class     |
| --- | ---------------------------------------- | ----------------------------------------------------------- | --------- |
| S1  | an open one with one line of two counted | 200; `lines: 2`, `linesCounted: 1`, `linesAdjusted: 0`      | happy 200 |
| S2  | an id nobody has                         | 404 `inventory.stocktake_not_found`                         | notfound  |
| S3  | a guest; an admin without the permission | 401; 403                                                    | 🔒 authz  |
| S4  | 🔒 an operator of another organisation   | 404 `inventory.stocktake_not_found`, and nothing is written | ownership |

**Not applicable:** `conflict`, `list` (one record), `locale`.
