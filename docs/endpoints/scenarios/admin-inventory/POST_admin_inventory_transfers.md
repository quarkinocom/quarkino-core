---
id: POST /admin/inventory/transfers
auth: admin
feature: "—"
permission: inventory.config
test: test/endpoint/admin/stock-transfers.test.ts
dependsOn:
  - POST /admin/inventory/units/{id}/movements
settings: []
i18n: error messages only
notes: "One transaction writes the movement out of one location and the movement into another, under the system reason `transfer` and one document id (#132)."
---

# POST /admin/inventory/transfers — scenarios

- **Tier:** 4 · **Auth:** admin · **Permission:** `inventory.config` · **Area:** admin-inventory
- **Test:** `test/endpoint/admin/stock-transfers.test.ts`

Stock of one unit moves from one of the organisation's locations to another. The two movements are
written together or not at all, so the unit's total (and its availability) does not change and the
ledger's per-location balances do. The source location's balance is read under the unit's lock: of
two transfers that fit alone and not together, one is refused (S6). Audited as `stock.transfer`;
takes the optional `Idempotency-Key`, and a repeat moves nothing.

| #   | Given / When                                                   | Then                                                                                 | Class                  |
| --- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------- |
| S1  | a unit with ten at the default location, four moved to another | 201; the ledger holds -4 and +4 under one document id; the unit's total is unchanged | happy · **round-trip** |
| S2  | a quantity of zero, or a missing field                         | 400                                                                                  | validation             |
| S3  | the response and the ledger agree                              | `balances` equals the sum of each location's movements                               | round-trip             |
| S4  | no session                                                     | 401                                                                                  | unauth                 |
| S5  | an admin without `inventory.config`                            | 403                                                                                  | forbidden              |
| S6  | more than the source holds, alone or by two transfers at once  | 422 `inventory.stock_below_zero`; nothing is written                                 | conflict               |
| S7  | the same location twice                                        | 422 `inventory.transfer_same_location`                                               | validation             |
| S8  | a location or unit that is not in the acting organisation      | 404                                                                                  | ownership              |
| S9  | the same `Idempotency-Key` twice                               | the first answer, `Idempotent-Replayed: true`, one pair of movements                 | conflict               |
| S10 | a hand-written movement naming the `transfer` reason           | 422 `inventory.reason_written_by_documents`                                          | validation             |
