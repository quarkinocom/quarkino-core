---
id: PUT /admin/inventory/stocktakes/{id}/counts
auth: admin
feature: "—"
permission: stocktake.edit
test: test/endpoint/admin/stocktakes.test.ts
dependsOn:
  - GET /admin/inventory/stocktakes/{id}/lines
settings: []
i18n: n/a
notes: "Every count in the body or none of them. A recount replaces."
---

# PUT /admin/inventory/stocktakes/{id}/counts — scenarios

- **Auth:** admin · **Permission:** `stocktake.edit`
- **Test:** `test/endpoint/admin/stocktakes.test.ts`

What was found. A recount replaces the figure. The body is recorded whole or not at all, and never after the close: this write and the close take the same row.

| #   | Given / When                                         | Then                                                                  | Class      |
| --- | ---------------------------------------------------- | --------------------------------------------------------------------- | ---------- |
| S1  | two lines counted, one of them again                 | 200 with `recorded` and the progress; the last figure stands; audited | round-trip |
| S2  | a unit the stocktake never listed, beside one it did | 422 naming `productUnitId`; neither is recorded                       | validation |
| S3  | a negative; a fraction; 201 counts                   | 400                                                                   | validation |
| S4  | a stocktake that is closed                           | 409 `inventory.stocktake_not_open`; the line unchanged                | conflict   |
| S5  | an id nobody has                                     | 404                                                                   | notfound   |
| S6  | a guest; an admin without the permission             | 401; 403                                                              | 🔒 authz   |
| S7  | 🔒 an operator of another organisation               | 404 `inventory.stocktake_not_found`, and nothing is written           | ownership  |

**Not applicable:** `locale`.

**Round 2 of #8.** A count line may carry `countedAt`: not in the future and not before the stocktake opened, else `422` `inventory.stocktake_counted_at_out_of_range`; absent means now (F-477).
