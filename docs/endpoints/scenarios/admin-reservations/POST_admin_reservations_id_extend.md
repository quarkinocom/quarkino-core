---
id: POST /admin/reservations/{id}/extend
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-lookups.test.ts
dependsOn: [GET /admin/reservations/]
settings: [hold.max_extension_hours, hold.max_total_lifetime_hours]
i18n: error messages only
notes: "400 on a missing reason, declared since #994. The round-trip asserts the row was UPDATED, not released and re-taken."
---

# POST /admin/reservations/{id}/extend — keeping a piece off the shelf for longer

- **Tier:** 3 · **Auth:** admin (`order_desk.edit`)
- **Test:** `test/endpoint/admin/order-desk-lookups.test.ts`

## The identity of the row is the assertion

"The piece stays held **throughout** — the row is updated, never released and re-taken, so there is
no window in which somebody else could buy it." A test that asserted only "the expiry moved" would
pass against a release-and-re-take, which is the implementation the design is refusing.

So S1 asserts three things about the **same row**: its id is unchanged, its status is still `ACTIVE`,
and its expiry is later than before. The id is the one that distinguishes the two implementations.

`test/integration/order-desk-hold-actions.test.ts` proves the bounds: beyond the total lifetime needs
the override capability and records it, an extension with no reason is refused, a settings change
never moves a live hold. Referenced, not repeated.

## An expired hold is refused, not resurrected

S5 pushes a hold's expiry into the past and asks for an extension. The refusal is asserted **with
the row** — the expiry is still in the past afterwards — because a refusal that had already written
the new date is the failure a status assertion cannot see.

| #   | Given / When                                | Then                                           | Class              |
| --- | ------------------------------------------- | ---------------------------------------------- | ------------------ |
| S1  | a live hold, `{ hours: 1, reason }`         | 200; same row id, still `ACTIVE`, expiry later | happy + round-trip |
| S2  | 🔴 no `reason`                              | **400** — declared since #994                  | validation         |
| S3  | `hours: 0`                                  | 400 — the schema excludes it                   | validation         |
| S4  | a hold id that is not a hold                | 404                                            | notfound           |
| S5  | a hold whose time has passed                | refused; the expiry is untouched               | conflict           |
| S6  | no cookie; a garbage token; `orders:manage` | 401, 401, 403                                  | unauth + forbidden |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.

## A hold released in between is not extended (#8: F-124)

The write is guarded on the hold still being `ACTIVE`. A hold released or sold after it was read is
answered **409** `order_desk.hold_not_active`, and its end and extension count are unchanged.

| Scenario                                    | Expected                                        | Test                               |
| ------------------------------------------- | ----------------------------------------------- | ---------------------------------- |
| the hold is released between read and write | 409; `expiresAt` and `extensionCount` unchanged | `order-own-holds.test.ts` 🔴 F-124 |

## A hold that ends with its order (#8: F-091)

A finalised order's hold ends when the order is cancelled or sold, not on a date: extending it is
**409** `order_desk.hold_ends_with_order`. A draft's hold ends when the draft expires, so extending
it moves the draft's `expiresAt` to the new end. Tested in `order-own-holds.test.ts`.
