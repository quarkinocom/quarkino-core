---
id: DELETE /admin/shipping/methods/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-carriers-and-methods.test.ts
dependsOn: [POST /admin/shipping/methods]
settings: []
i18n: error messages only
notes: "🔴 A wide cascade — rates, the delivery calendar and every slot go with the method, silently and in one 204. Placed orders survive on their snapshot. 🔴 The lost race is a 500 (#842)."
---

# DELETE /admin/shipping/methods/{id} — one 204, four tables

- **Tier:** 4 · **Auth:** admin (`shipping.destroy` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-carriers-and-methods.test.ts`

## 🔴 The cascade is the story

Three models declare `onDelete: Cascade` toward `ShippingMethod` — `ShippingRate`,
`ShippingWindowConfig` and `ShippingSlot` — and slot bookings cascade from the slots in turn. Deleting
a method therefore deletes its prices, its delivery calendar and its whole booked schedule, in one
request that answers `204` and says nothing about any of it.

S2 measures it rather than describing it: a method with a rate, a window config and two slots, counted
before and after. The endpoint is not wrong to cascade — a rate for a method that no longer exists is
meaningless — but the response gives an operator no way to know what a delete is about to cost, and
this is a destructive admin action reachable from a single button. Recorded as behaviour, with the
counts, so a future change to any of the four relations shows up here as a failing number rather than
as a support ticket.

## Placed orders are not part of it

`Order` has no relation to `ShippingMethod` at all. It snapshots `shippingMethodTitle` and
`shippingCourier` at checkout, and `shippingMethodId` is a bare nullable column for re-quoting a draft.
So a paid order keeps its shipping description after the method is deleted; only a draft loses the
ability to re-quote. S3 asserts the paid case, which is the one the business cares about.

This is the same snapshot discipline as `Shipment.carrierKey` in
`DELETE /admin/shipping/carriers/{id}`, and the opposite of the slot delete, where bookings cascade and
the order's `deliverySlotId` is left dangling.

## 🔴 The lost race is a 500 (#842)

`deleteShippingMethod` is find-then-delete with nothing between, so the second of two interleaved
requests gets a raw Prisma P2025 rather than a 404. One of twelve call sites of that shape counted on
#842. S5 states the intended behaviour and is skipped; S6 is the deterministic sibling that proves the
raw rejection without needing an interleaving to occur, so the evidence does not depend on timing.

| #   | Given / When                                                    | Then                                                                                      | Class              |
| --- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------ |
| S1  | an existing method with nothing attached                        | 204 with an empty body; the row is gone                                                   | happy + round-trip |
| S2  | 🔴 a method with a rate, a window config and two slots          | 204; all four counts fall to zero — a silent cascade across three tables                  | round-trip         |
| S3  | a paid order placed through the method, then the method deleted | the order survives with `shippingMethodTitle` and `shippingCourier` intact                | round-trip         |
| S4  | a fabricated id; then the same id again after a real delete     | 404 `NOT_FOUND` both times — no tombstone                                                 | notfound           |
| S5  | 🔴 the same id deleted twice concurrently                       | one 204 and one 404 — **skipped, #842** (today `[204, 500]`)                              | conflict           |
| S6  | 🔴 the repository's `deleteMethod` on an id already gone        | rejects with Prisma `P2025` — the raw error #842 lets escape, proved without a race       | conflict           |
| S7  | any successful delete                                           | one audit row: `shipping.delete`, `targetType: "shipping"`, `metadata.resource: "method"` | round-trip         |
| S8  | no cookie; an admin without `shipping:manage`; a customer       | 401, 403, 403 — and the method still exists after all three                               | unauth + forbidden |
| S9  | 🔴 a method whose slot has a live booking for today or later    | 409 `shipping.method_booked`; the method, the slot and the booking stay (F-147)           | conflict           |

**Not applicable:** `validation` (an id is the only input), `list`, `ownership`, `feature-gate`,
`locale`, `pii`, `ratelimit`.
