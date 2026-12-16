---
id: GET /admin/shipping/methods/{methodId}/availability
auth: admin
feature: "—"
test: test/endpoint/admin/delivery-availability.test.ts
dependsOn:
  - PUT /admin/shipping/methods/{methodId}/window
  - POST /admin/shipping/methods/{methodId}/slots
settings: []
i18n: error messages only
notes: "🔴 `remaining` is NOT clamped — a negative is an over-subscribed date (#764)."
---

# GET /admin/shipping/methods/{methodId}/availability — scenarios

- **Auth:** admin · **Permission:** `shipping.view`
- **Depends on:** a window (`PUT …/window`) and at least one slot (`POST …/slots`)
- **Test:** `test/endpoint/admin/delivery-availability.test.ts`
- **Perf (measured):** p95 **52ms** vs the tier-4 budget (good ≤ 100 ms, great ≤ 50 ms) → **pass**, and the only endpoint in this bundle outside the _great_ band. Benched over a 30-day window with 12 slots — 360 rows and a group-by, which is the widest response here and the reason the number is what it is. It passes, so it is not optimised: the budget exists to say when something misses, not to invite tuning.

## Why this is an endpoint and not a column (#764)

The admin surface showed configuration and never consumption. `GET …/slots` returns `capacity`;
nothing returned the per-`(slot, date)` booking count. An operator reading "capacity 10" on a slot
with ten seats already gone on Saturday could not tell, a panel had nothing to derive it from, and
the only way to find out was to attempt a booking and be refused.

Usage is per **date** and the slot list is per **slot**, so it could never have been one more
column: a slot has as many numbers as its window has bookable days. Hence a calendar read.

## The two distinctions it exists to make

**No calendar is not an empty calendar.** `windowConfigured: false` with `days: []` means the method
has no delivery window at all; `windowConfigured: true` with `days: []` means it has one and it is
closed on every day in range. The first needs "configure a delivery window", the second needs "open
a day", and a single empty list would send both operators to the wrong action.

🔴 **`remaining` is `capacity - booked`, unclamped.** A negative value is an over-subscribed date.
Clamping at zero would hide precisely the state this endpoint exists to surface — #763 reports it at
the moment an operator causes it; this is where anybody looking afterwards can still see it.

## What it deliberately does not offer

**No `from`/`to`.** The range is the method's own bookable window, computed by `resolveBookableDates`
— lead days, the cut-off, closed weekdays, holidays and `maxAdvanceDays`. The bound is therefore the
configuration rather than a parameter somebody could pass 3650 to.

**Disabled slots are included**, unlike the storefront's `resolveMethodWindow`, which lists enabled
slots only and hides capacity entirely. An operator needs the opposite on both counts: the band they
switched off is the one they go looking for when nothing is bookable, and the capacity is the number
they are spending.

| #   | Given / When                                               | Then                                                                                              | Class              |
| --- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a window open for four days and two slots                  | 200; four days, each carrying both slots with `capacity`, `booked: 0` and `remaining`             | happy              |
| S2  | one seat booked on the second date                         | that date shows `booked: 1`, `remaining: 2`; the other dates are untouched                        | happy              |
| S3  | 🔴 two seats booked, then capacity cut to 1                | that date shows `capacity: 1`, `booked: 2`, **`remaining: -1`** — not clamped to zero             | happy              |
| S4  | a method with no window vs one closed every weekday        | `{ windowConfigured: false, timezone: null, days: [] }` vs `{ windowConfigured: true, days: [] }` | happy              |
| S5  | one enabled slot and one disabled                          | both listed, in sort order, each carrying its `enabled` flag                                      | happy              |
| S6  | `maxAdvanceDays: 1`, then a holiday on one of the two days | two days, then the holiday is absent — the window bounds the range, no parameter widens it        | happy              |
| S7  | a method id that does not exist                            | 404 `shipping.method_not_found`, before any calendar is computed                                  | notfound           |
| S8  | no cookie; then an admin without `shipping:manage`         | 401, then 403                                                                                     | unauth + forbidden |

**Not applicable:** `validation` (no body, no query — the range is not a parameter), `round-trip`
(read-only), `conflict`, `list` (not a paginated collection: the shape is a calendar bounded by the
window, so there is no page to bound), `ownership` and `feature-gate` (`ShippingSlot` and
`ShippingWindowConfig` are `global_` — instance-wide, unflagged), `pii`, `ratelimit` (admin default).
