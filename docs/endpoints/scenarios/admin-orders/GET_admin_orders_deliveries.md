---
id: GET /admin/orders/deliveries
auth: admin
feature: "—"
test: test/endpoint/admin/order-delivery-reads.test.ts
dependsOn: []
settings: []
perf:
  notBenchable: "the benchmark's fixtures seed no delivery slot and no booked seat; one page of seats and their count, indexed on (slot_date, status), over at most 92 days"
i18n: error messages only
notes: "By the booked seat and not by the method's calendar, so a day since closed still shows whoever is waiting (#348). Held to the operator's own organisation."
---

# GET /admin/orders/deliveries — what goes out on these days

- **Tier:** 3 · **Auth:** admin (`orders.list`)
- **Test:** `test/endpoint/admin/order-delivery-reads.test.ts`

The method's calendar (`GET /admin/shipping/methods/{methodId}/availability`) counts seats on the days
that can still be booked, and names nobody. This lists the seats orders hold, on any day.

| #   | Given / When                                             | Then                                                                                                                                                                   | Class      |
| --- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 two seats on one day, one the day after, one released | 200, the day's two by hour, with method, band, recipient, phone, city, address, second phone and map pin (null with none, #358, #66) and order; the released is absent | happy      |
| S2  | `methodId`; `pageSize=1&page=3`                          | only that method's; the third of three, `total` 3                                                                                                                      | list       |
| S3  | 🔒 a seat of another organisation's order                | absent; its own operator sees that one alone                                                                                                                           | ownership  |
| S4  | no `to`; a date that is not `yyyy-mm-dd`                 | 400                                                                                                                                                                    | validation |
| S5  | 30 February; backwards; more than 92 days                | 422 `order.deliveries_range_invalid`                                                                                                                                   | validation |
| S6  | nobody signed in; an operator who may not list orders    | 401; 403                                                                                                                                                               | authz      |
| S7  | an address that names a place, read in Persian           | `divisionId`, and `cityName` and `provinceName` in Persian where it has them; null on an order with no address                                                         | locale     |

**Not applicable:** `notfound` (a range with nothing in it is an empty list), `conflict`, `feature-gate`,
`locale`, `ratelimit`, `idempotency`.
