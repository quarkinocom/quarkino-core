---
id: POST /admin/inventory/units/{id}/movements
auth: admin
feature: "—"
permission: inventory.config
test: test/endpoint/admin/product-variants.test.ts
dependsOn:
  - POST /admin/inventory/products/{entryId}/units
settings: []
i18n: error messages only
notes: "Writes through recordMovement, the ledger's one write point. The movement is its own audit: actor, time, quantity, reason. The reason decides the kind; a sale's and a return's reasons are not an operator's."
---

# POST /admin/inventory/units/{id}/movements — scenarios

- **Auth:** admin · **Permission:** `inventory.config` (reachable from `settings:manage` and from `inventory_config:manage`, #1033)
- **Test:** `test/endpoint/admin/product-variants.test.ts`

## One movement, for one unit

A size's stock is its own. The body names a declared stock reason and a signed quantity, and the
route records one movement for the unit in the path: the other sizes of the product are untouched
(S1). The reason belongs to one kind of movement, so the kind is not in the body, and the quantity
must go the way the kind allows.

`sold_out` and `returned_in` are written by a sale and by a claim, each with the document that
caused it. Their reasons are refused here (S4): a figure that is wrong after either is corrected with
an `adjustment` reason. A movement that would take out more than the unit has is refused and leaves
no row.

## What it does to what is on sale

A variant is created with no stock and is not offered. The delivery that gives it a balance puts it
on sale; a write-off that empties it takes it off (S2). A held unit stays held, since its hold ends
by its own path, and a retired unit is counted and stays off sale (S3). The product then reads as
available from its units on sale.

The low-stock alert reads each unit's own balance against its own threshold, and skips a retired
unit (S6).

| #   | Given / When                                                                                      | Then                                                                                                          | Class      |
| --- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | sizes M and L, L with no stock; a delivery of 5 for L, with a note                                | 201; L holds 5 and is on sale, M is unchanged; the movement names the reason and the operator                 | happy      |
| S2  | write-offs that empty L, then M                                                                   | 201 each; L goes off sale at zero; the product reads `sold` when the last size is empty                       | round-trip |
| S3  | a delivery for a held size; a count for a retired one                                             | 201 each; the held one stays `reserved`; the retired one is counted and stays off sale                        | happy      |
| S4  | an undeclared reason, an inactive one, a sale's, a return's; a wrong sign, zero; more than is     | 422 naming `reasonKey` four times, `quantity` three; nothing is written                                       | validation |
| S5  | no reason, a fraction, an unknown property; no such unit; a guest; an admin without the right     | 400 three times; 404; 401; 403                                                                                | unauth     |
| S6  | two sizes with a threshold of 2, holding 1 and 9; then the low one retired                        | the alert counts one, then none                                                                               | happy      |
| S9  | 🔒 an operator of another organisation                                                            | 404, and no movement is written                                                                               | ownership  |
| S10 | 🔴 stock moved out of the default place, then a write-off that names none, for more than it holds | 422 `inventory.location_holds_less`; with the place named 201 (`test/endpoint/admin/stock-transfers.test.ts`) | validation |
| S11 | 🔴 two of them at once                                                                            | one 201, one 422; the place ends at nought                                                                    | conflict   |

S9 sits in the file's closing block, which covers the variant routes together. A 409 is answered when
the organisation has no default stock location (`inventory.no_default_location`), the ledger's own
refusal, held by its tests.

**Not applicable:** `conflict` beyond the note above, `feature-gate`, `locale`, `list`, `pii`.

**Round 2 of #8.** The reasons a document writes (`stocktake`, `opening_balance`, `reconciliation`, `cost_correction`) are refused `422` `inventory.reason_written_by_documents` (F-473); `correction` is the operator's own adjustment reason. The refusal below nought names the unit in `details.units` (F-475).
