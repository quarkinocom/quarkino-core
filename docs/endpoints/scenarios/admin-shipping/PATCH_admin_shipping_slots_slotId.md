---
id: PATCH /admin/shipping/slots/{slotId}
auth: admin
feature: "—"
test: test/endpoint/admin/delivery-slots.test.ts
dependsOn:
  - POST /admin/shipping/methods/{methodId}/slots
settings: []
i18n: error messages only
notes: "Capacity may be lowered below live bookings — accepted, and the reply names the dates (#763)."
---

# PATCH /admin/shipping/slots/{slotId} — scenarios

- **Auth:** admin · **Permission:** `shipping.edit`
- **Depends on:** `POST /admin/shipping/methods/{methodId}/slots`
- **Test:** `test/endpoint/admin/delivery-slots.test.ts`
- **Perf (measured):** p95 **22ms** against the tier-4 budget (good ≤ 100 ms, great ≤ 50 ms) → **pass (great)**. Benched with an admin session (#762); record: `docs/endpoints/perf/`.

## 🔴 The AC that found something, and what was done about it (issue AC 2, #763)

`updateShippingSlot` used to call `assertSlotValid`, which checks that `capacity` is an integer ≥ 1
**and nothing else**. It never looked at bookings. So an operator could take a slot from capacity 3
to capacity 1 while two seats were already booked on a future date, and the endpoint answered a plain 200.

What happened next was better than it sounds and worse than it looked:

- It did **not** overbook. The seat count is derived from `SlotBooking` rows, never cached, so
  `booked >= slot.capacity` is simply true and every further booking is refused.
- The two existing bookings stood. Nobody was bumped, nothing was deleted.
- The date was **over-subscribed** — two deliveries on a slot the operator believed held one — and
  nothing said so: not the response, not the audit entry, not the slot list.

**#763 resolved it by reporting rather than refusing.** The reduction stays possible, because an
operator reducing capacity when a courier calls in sick still needs to, and the workaround for a
refusal is to delete and recreate the slot — which cascades every booking away. Instead the reply
carries the consequence:

```json
{ "slot": {}, "overSubscribed": [{ "date": "2099-12-01", "booked": 2, "capacity": 1 }] }
```

Three properties of that field are contract, and each has a scenario:

- **It is absent, not empty, when the change caused nothing** — so a panel can treat its presence as
  the warning itself rather than inspecting a length.
- **Only dates from today forward appear**, where today is read in the **method's own timezone**
  (`todayInTimezone`). At 01:00 in Rome it is still yesterday in UTC, and that day's over-subscription
  is very much still today's problem. A delivery already made is not something anyone can act on.
- **Additive.** `spec:diff` classifies it `response-property-added`; every existing client reading
  `slot` is unaffected.

## The 404 says nothing about why

`PATCH /admin/shipping/slots/{slotId}` is not nested under a method — the slot id stands alone — so
there is no "slot belonging to another method" to reject, which is what the issue's AC 4 assumed.
`ShippingSlot` is also `global_` in `scoped-tables.ts`: instance-wide, with no organisation column,
so there is no ownership refusal either. What remains is that an unknown id and a just-deleted id
give the **same** 404, which S4 asserts as a pair.

## The concurrency guard this endpoint's input feeds (issue AC 1)

## One capability, four permissions

The routes declare `shipping.view`, `shipping.list`, `shipping.create`, `shipping.edit` and
`shipping.destroy`, but all five expand from the single `shipping:manage` capability
(`legacy-aliases.ts`: `{ resources: ["shipping"], actions: MANAGE }`). So a forbidden actor is denied
**all** of them together — an admin who may read the calendar but not change it is not expressible
today. The scenario below asks for the refusal that exists, not the one the permission names imply.

AC 1 asks that two concurrent bookings of the last seat leave exactly one booking. No endpoint in
this bundle books anything — booking is `bookSlotAtomic`, called from checkout and the order desk —
but `capacity` is the number that guard reads, and this is the endpoint that changes it. So S6
verifies the guard directly, with two real overlapping transactions rather than a mocked one:
`pg_advisory_xact_lock(hashtext('slot:<id>:<date>'))`, then a count of committed rows.

| #   | Given / When                                                     | Then                                                                                                                        | Class              |
| --- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | rename a slot and change its capacity and `enabled`              | 200; a following list shows every changed field and leaves the untouched ones alone                                         | happy + round-trip |
| S2  | 🔴 capacity 3 → 1 while 2 seats are booked for a future date     | 200 with `overSubscribed: [{ date, booked: 2, capacity: 1 }]`; both bookings survive and the next attempt is refused `full` | round-trip         |
| S2b | capacity raised, then a rename with no capacity at all           | 200 twice, and **no `overSubscribed` key** in either — absence means "nothing to tell you"                                  | round-trip         |
| S2c | capacity cut below two bookings on a date already past           | 200 with no `overSubscribed` — an operator cannot act on a delivery already made                                            | round-trip         |
| S3  | `capacity: 0`; then `endTime` before `startTime`                 | 400 `REQUEST_VALIDATION`, then 422 `VALIDATION_FAILED` naming `endTime`                                                     | validation         |
| S4  | an id that never existed; then an id deleted a moment earlier    | 404 `shipping.slot_not_found` **both times, identically** — the refusal is not an oracle                                    | notfound           |
| S5  | no cookie; then an admin without `shipping:manage`               | 401, then 403 — and the slot is unchanged after both                                                                        | unauth + forbidden |
| S6  | 🔴 two concurrent transactions booking the last seat on one date | exactly one succeeds, the other is refused `full`; one `SlotBooking` row exists                                             | conflict           |

**Not applicable:** `list`, `ownership` and `feature-gate` (instance-wide, unflagged, no owner
column), `pii`, `ratelimit` (admin default).

## `weekdays` (#145)

A slot takes `weekdays` (ISO: 1 Monday to 7 Sunday; empty is every day). A booking on another day is
`400 checkout.delivery_slot_not_that_day`, and the day's `remaining` leaves the slot out. Test:
`test/endpoint/admin/delivery-slot-weekdays.test.ts`.
