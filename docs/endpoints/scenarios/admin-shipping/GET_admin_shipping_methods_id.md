---
id: GET /admin/shipping/methods/{id}
auth: admin
feature: "—"
permission: shipping.view
test: test/endpoint/admin/shipping-zones-and-rates.test.ts
dependsOn:
  - POST /admin/shipping/methods
settings: []
i18n: error messages only
notes: "One method, with what its deletion takes and what refuses it (#93)."
---

# GET /admin/shipping/methods/{id} — scenarios

- **Auth:** admin · **Permission:** `shipping.view`
- **Test:** `test/endpoint/admin/shipping-zones-and-rates.test.ts`

`uses` counts the rates and the slots that go with the method, and the deliveries booked for today or later. While there is one, `DELETE /admin/shipping/methods/{id}` answers 409, so a screen can say so before the attempt.

| #   | Given / When                                                         | Then                                                                                                        | Class     |
| --- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------- |
| S1  | a method with a rate, a slot, one delivery to come and one long past | 200; the row the list answers, `uses: { rates: 1, slots: 1, upcomingBookings: 1 }`, and the deletion is 409 | happy 200 |
| S2  | an id nobody has                                                     | 404 `shipping.method_not_found`                                                                             | notfound  |
| S3  | no cookie; an admin without `shipping:manage`                        | 401; 403                                                                                                    | 🔒 authz  |

**Not applicable:** `validation` (any string is a legal id), `conflict`, `list`, `ownership` (zones, methods and rates belong to the instance), `locale`.
