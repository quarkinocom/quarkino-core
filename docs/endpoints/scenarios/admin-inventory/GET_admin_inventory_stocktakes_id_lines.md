---
id: GET /admin/inventory/stocktakes/{id}/lines
auth: admin
feature: "—"
permission: stocktake.view
test: test/endpoint/admin/stocktakes.test.ts
dependsOn:
  - GET /admin/inventory/stocktakes/{id}
settings: []
i18n: n/a
notes: "Expected, counted, moved since and adjusted, line by line."
---

# GET /admin/inventory/stocktakes/{id}/lines — scenarios

- **Auth:** admin · **Permission:** `stocktake.view`
- **Test:** `test/endpoint/admin/stocktakes.test.ts`

What was expected and what was found. After the close, also what moved while the count ran and the adjustment that reconciled it: both are kept, because _why did stock drop by 40_ is asked months later.

| #   | Given / When                                               | Then                                                                                            | Class      |
| --- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------- |
| S1  | a closed count where two sold meanwhile and one is missing | 200; `movedSinceSnapshot: -2`, `adjustment: -1` and the movement's id, with the product's title | happy 200  |
| S2  | `counted=false`; `adjusted=true`                           | the line nobody counted; the line the close adjusted                                            | list       |
| S3  | an unknown parameter                                       | 400                                                                                             | validation |
| S4  | an id nobody has                                           | 404                                                                                             | notfound   |
| S5  | a guest; an admin without the permission                   | 401; 403                                                                                        | 🔒 authz   |
| S6  | 🔒 an operator of another organisation                     | 404 `inventory.stocktake_not_found`, and nothing is written                                     | ownership  |

**Not applicable:** `conflict`, `locale`.
