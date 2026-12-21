---
id: DELETE /admin/shipping/slots/{slotId}
auth: admin
feature: "—"
test: test/endpoint/admin/delivery-slots.test.ts
dependsOn:
  - POST /admin/shipping/methods/{methodId}/slots
settings: []
i18n: error messages only
notes: "Refused (409) while a live booking is on it for today or later. Past and released bookings go with the slot; deliverySlotId dangles."
perf:
  notBenchable: "removes its own subject; every request after the first is a 404, so a load test measures the refusal"
---

# DELETE /admin/shipping/slots/{slotId} — scenarios

- **Auth:** admin · **Permission:** `shipping.destroy`
- **Depends on:** `POST /admin/shipping/methods/{methodId}/slots`
- **Test:** `test/endpoint/admin/delivery-slots.test.ts`

## 🔴 The most destructive endpoint in this bundle, and it looks like the least (issue AC 3)

`SlotBooking.slot` is declared `onDelete: Cascade`. Deleting a slot therefore deletes every booking
ever made on it, with no soft delete and no version history on this model. There is no undo, so a
slot with a live booking for today or later, in the method's own time zone, is **not deleted**: 409
`shipping.slot_booked` (F-147). An operator switches it off instead, which stops new bookings and
keeps the old ones. The slot's row is locked while its bookings are counted, so a booking under way
finishes first and is counted.

What survives is on the order, not on the slot:

- `Order.deliveryDate` is a plain column, so **the date promised to the customer is intact**. This is
  the part that matters and the part S2 asserts.
- `Order.deliverySlotId` is a bare `String?` **with no relation and no foreign key**. After the
  delete it points at a row that no longer exists. Nothing dereferences it on a finalised order —
  only draft re-selection calls `findSlotById` — so it is inert rather than dangerous, but it is
  inert data that looks live.

Compare `DELETE /methods/{methodId}/window`, which removes the calendar rules and touches no slot and
no booking. Two deletes on one subject, one destructive and one not.

## Not idempotent, and that is the right way round

## One capability, four permissions

The routes declare `shipping.view`, `shipping.list`, `shipping.create`, `shipping.edit` and
`shipping.destroy`, but all five expand from the single `shipping:manage` capability
(`legacy-aliases.ts`: `{ resources: ["shipping"], actions: MANAGE }`). So a forbidden actor is denied
**all** of them together — an admin who may read the calendar but not change it is not expressible
today. The scenario below asks for the refusal that exists, not the one the permission names imply.

`deleteShippingSlot` reads the slot first and throws `NotFoundError` when it is gone, so a second
DELETE is a 404 rather than another 204 — unlike the window delete, which uses `deleteMany` and
succeeds either way. An operator repeating a slot delete is far more likely to be on the wrong id
than to be clicking twice, so the refusal is worth more than the idempotence here.

| #   | Given / When                                       | Then                                                                                               | Class                 |
| --- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------- |
| S1  | a slot with no bookings                            | 204; it is gone from the method's list and `total` drops by one                                    | happy + round-trip    |
| S2  | 🔴 a slot with a booked order for a future date    | 409 `shipping.slot_booked`; once the seat is released, 204, and the order keeps its `deliveryDate` | conflict + round-trip |
| S3  | DELETE the same id again                           | 404 `shipping.slot_not_found` — not a second 204                                                   | notfound              |
| S4  | an id that never existed                           | the same 404 as S3, byte for byte — the refusal does not say which slots once existed              | notfound              |
| S5  | no cookie; then an admin without `shipping:manage` | 401, then 403 — and the slot is still listed afterwards                                            | unauth + forbidden    |
| S6  | a sibling slot on the same method                  | untouched by the delete — the cascade reaches bookings, not neighbours                             | happy                 |

**Not applicable:** `validation` (no body, no query), `list`, `ownership` and `feature-gate`
(instance-wide, unflagged), `locale`, `pii`, `ratelimit` (admin default).
