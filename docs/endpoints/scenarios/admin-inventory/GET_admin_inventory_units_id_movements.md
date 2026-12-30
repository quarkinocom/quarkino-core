---
id: GET /admin/inventory/units/{id}/movements
auth: admin
feature: "—"
permission: inventory.view
test: test/endpoint/admin/product-variants.test.ts
dependsOn:
  - POST /admin/inventory/units/{id}/movements
settings: []
i18n: error messages only
notes: "What happened to one unit of stock, newest first (#93)."
---

# GET /admin/inventory/units/{id}/movements — scenarios

- **Auth:** admin · **Permission:** `inventory.view`
- **Test:** `test/endpoint/admin/product-variants.test.ts`

The answer to _why is this three?_: each movement with its reason, its place (`location {id, key, name}`), who recorded it and what caused it. `balance` is what all of them add up to, whatever the page or the filter, so it can be read beside the figure the unit shows. What the shop paid is not here.

| #   | Given / When                                       | Then                                                                                                                                          | Class      |
| --- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a unit that took two deliveries                    | 200; newest first, the reason, the note and the person; the movement the system wrote has `actor: null`; `balance` equals the unit's quantity | happy 200  |
| S2  | `pageSize=1`; a `reasonKey` nothing is filed under | one row, and an empty page; `balance` is unchanged                                                                                            | list       |
| S3  | an unknown parameter                               | 400                                                                                                                                           | validation |
| S4  | an id nobody has                                   | 404 `inventory.unit_not_found`                                                                                                                | notfound   |
| S5  | no cookie; an admin without the permission         | 401; 403                                                                                                                                      | 🔒 authz   |
| S6  | 🔒 an operator of another organisation             | 404                                                                                                                                           | ownership  |

**Not applicable:** `conflict`, `locale`.
