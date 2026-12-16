---
id: GET /admin/shipping/methods/{methodId}/slots
auth: admin
feature: "—"
test: test/endpoint/admin/delivery-slots.test.ts
dependsOn:
  - POST /admin/shipping/methods
settings: []
i18n: error messages only
notes: "Lists capacity but NOT how much of it is spent — bookings are not exposed here (see the doc)."
---

# GET /admin/shipping/methods/{methodId}/slots — scenarios

- **Auth:** admin · **Permission:** `shipping.view`
- **Depends on:** `POST /admin/shipping/methods`
- **Test:** `test/endpoint/admin/delivery-slots.test.ts`
- **Perf (measured):** p95 **22ms** against the tier-4 budget (good ≤ 100 ms, great ≤ 50 ms) → **pass (great)**. Benched with an admin session (#762); record: `docs/endpoints/perf/`.

## What a scheduling screen can and cannot render from this

Each row carries `label`, `startTime`, `endTime`, `capacity`, `enabled` and `sortOrder`, with
`total`/`page`/`pageSize` alongside. That is enough to draw the bands.

It is **not** enough to show how full they are. Capacity is spent per `(slot, date)` and counted from
`SlotBooking` rows, and no endpoint in this bundle exposes that count — so an operator reading this
list sees "capacity 10" on a slot with ten seats already taken on Saturday and cannot tell. The
client cannot derive it either: there is nothing to derive it from. That is a gap in the contract
rather than a defect in this endpoint, and it is filed as #764 rather than papered over here.

## The ordering is a decision, not a default

## One capability, four permissions

The routes declare `shipping.view`, `shipping.list`, `shipping.create`, `shipping.edit` and
`shipping.destroy`, but all five expand from the single `shipping:manage` capability
(`legacy-aliases.ts`: `{ resources: ["shipping"], actions: MANAGE }`). So a forbidden actor is denied
**all** of them together — an admin who may read the calendar but not change it is not expressible
today. The scenario below asks for the refusal that exists, not the one the permission names imply.

`defaultSort` is `["sortOrder", "startTime"]`: the operator's own arrangement first, and the clock as
the tie-breaker. `sortable` also offers `startTime` and `createdAt`. A list whose order is unstable
between two identical requests makes pagination lose and repeat rows, so the tie-breaker is the part
worth asserting.

| #   | Given / When                                            | Then                                                                                   | Class              |
| --- | ------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------ |
| S1  | a method with three slots                               | 200; every slot's fields present, `total` equals the row count                         | happy              |
| S2  | slots given equal `sortOrder` and different start times | default order is `sortOrder` then `startTime` — deterministic, so paging cannot repeat | list               |
| S3  | `?page=2&pageSize=2` over three slots                   | one row returned, `total` still 3, `page` and `pageSize` echoed                        | list               |
| S4  | `?sort=startTime`                                       | ordered by clock time, overriding the operator's arrangement                           | list               |
| S5  | a method with no slots at all                           | 200 `{ slots: [], total: 0 }` — an empty list, never a 404 and never an error          | list               |
| S6  | a method id that does not exist                         | 404 `shipping.method_not_found`, before any query runs                                 | notfound           |
| S7  | no cookie; then an admin without `shipping:manage`      | 401, then 403                                                                          | unauth + forbidden |

**Not applicable:** `round-trip` (read-only), `conflict`, `ownership`, `feature-gate`
(instance-wide, unflagged), `pii`, `ratelimit` (admin default).
