---
id: POST /admin/inventory/stocktakes/{id}/complete
auth: admin
feature: "—"
permission: stocktake.process
test: test/endpoint/admin/stocktakes.test.ts
dependsOn:
  - PUT /admin/inventory/stocktakes/{id}/counts
settings: []
i18n: n/a
notes: "The supervisor's act: whoever counts does not hold it by counting. Availability follows the new balance."
---

# POST /admin/inventory/stocktakes/{id}/complete — scenarios

- **Auth:** admin · **Permission:** `stocktake.process`
- **Test:** `test/endpoint/admin/stocktakes.test.ts`

Closes the count and writes one adjustment for each counted line that disagrees, after what moved while it ran. A line nobody counted adjusts nothing. Availability follows the balance as it does for a recorded delivery: a shelf found empty is off sale, and stock found on an empty one is back on it.

| #   | Given / When                                                         | Then                                                                                       | Class      |
| --- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------- |
| S1  | 10 on the shelf, 2 sold meanwhile, 7 found, another line not counted | 200 `COMPLETED`; the stock is 7, one movement of -1, the uncounted line untouched; audited | happy 200  |
| S2  | a shelf found empty; stock found where there was none                | the unit is off sale; the unit is on sale                                                  | round-trip |
| S3  | closed again; two closes at once                                     | 409; one of the two, and the movement written once                                         | conflict   |
| S4  | an id nobody has                                                     | 404                                                                                        | notfound   |
| S5  | a guest; an operator with `stocktake:manage`, who may count          | 401; 403, and nothing is adjusted                                                          | 🔒 authz   |
| S6  | 🔒 an operator of another organisation                               | 404 `inventory.stocktake_not_found`, and nothing is written                                | ownership  |

**Not applicable:** `validation` (no body), `locale`.

**Round 2 of #8.** The refusal of a close that would take stock below nought names every line and unit in `details.lines` (F-475).
