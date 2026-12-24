---
id: GET /admin/inventory/units/{id}/locations
auth: admin
feature: "—"
permission: inventory.view
test: test/endpoint/admin/stock-transfers.test.ts
dependsOn:
  - GET /admin/inventory/locations
settings: []
i18n: error messages only
notes: "What each stock location holds of one unit, summed from the ledger as a transfer sums its source (#172). Experimental."
---

# GET /admin/inventory/units/{id}/locations — scenarios

- **Auth:** admin · **Permission:** `inventory.view`
- **Test:** `test/endpoint/admin/stock-transfers.test.ts`

A transfer refuses more than its source holds, and what a source holds was said only in a transfer's own
answer: the form learnt the figure by being refused. This read gives it first. No balance per location is
stored: it is the sum of the unit's movements there, which is what the transfer checks, so the two agree.

Every location of the unit's organisation is listed, the default first and the empty ones with 0, since
the destination is usually an empty one. A quantity can be below nought: a write-off that names no
location is filed at the default one, also when the stock had been moved out of it. It is shown as it is.

| #   | Given / When                                                         | Then                                                                         | Class     |
| --- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------- |
| S1  | ten pieces at the default location, then four moved to another       | 10 and 0; then 6 and 4, the figures the transfer answers                     | happy 200 |
| S2  | 🔒 a unit of another organisation, asked by an operator of the first | 404 `inventory.unit_not_found`; its own operator sees its own locations only | ownership |
| S3  | an id nobody has                                                     | 404 `inventory.unit_not_found`                                               | notfound  |
| S4  | no cookie; an admin without the permission                           | 401; 403                                                                     | 🔒 authz  |

**Not applicable:** `validation` (one id), `list` (the locations of one organisation, not paginated), `conflict`, `round-trip` (a read), `locale`, `pii`.
