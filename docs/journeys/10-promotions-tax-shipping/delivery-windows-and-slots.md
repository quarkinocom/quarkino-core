# Delivery windows and slots

A method that must be booked has a window (which days) and slots (which hours, and how many seats). An operator sets them up, watches them fill, and takes hours away when a driver is ill.

## Who, and what must be true first

- **Changing a window or a slot is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Delivery manager** with `shipping.view` (window, availability and the list of slots), `.create`, `.edit`, `.destroy`. The `shipping` feature.
- A method with `requiresSlot` ([methods](shipping-methods-and-offers.md)). Without that flag the calendar is kept and never asked for.
- **Who books a seat.** A buyer at the checkout, with `deliverySlotId` and `deliveryDate` ([checkout](../12-buying/checkout.md)), and an operator on a draft ([draft delivery](../11-order-desk/draft-delivery-and-finalising.md)).
- **Screen.** `shipping`, the method's calendar tab.

## The map

```mermaid
flowchart TD
  W["Window: lead days, advance days, closed weekdays, holidays, cut-off, time zone"] --> D["Bookable dates, worked out at every question"]
  S["Slots: from, to, seats, weekdays, on or off"] --> C["Each date times each slot on that runs that weekday"]
  D --> C
  C --> O["Offered: seats left, never below 0"]
  O --> B{"An order is finalised"}
  B -->|"a seat left"| K["Booked"]
  B -->|"none"| F["409, the order is not made"]
  K -->|"order cancelled"| R["Released"]
  K -->|"slot or method deleted"| L["409 while it is today or later; past and released bookings go with it"]
```

## Journeys

### J1. Give a method its days

**Where they are.** The method's calendar: `GET /admin/shipping/methods/{methodId}/window` → `200` `{window: null}` when none, so the form opens empty.

1. They type: two days' notice, up to 14 ahead, closed on Friday and Saturday (0 is Sunday), the holidays, the cut-off 14:00, the time zone of the courier.
2. `PUT /admin/shipping/methods/{methodId}/window` → `200` with the window.
3. Read the days it makes: J3.

**Result.** The first day is today plus the notice, plus one more when it is past the cut-off **in that zone**; days closed or on holiday are left out, and nothing lies beyond the advance [src/services/shipping/windows.ts]. A closed day inside the notice is not skipped over: notice counts calendar days.

**If, and else.**

| What is different                                                                        | The answer                                                                                                                                                                      | What the person sees                                                                                                           | What they can do next      |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| **only the changed field is sent**                                                       | `200`, and every field left out is back at its default: notice 0, advance 14, no closed days, **no holidays, no cut-off, UTC**                                                  | a shorter form with a green tick                                                                                               | always send the whole form |
| notice larger than advance (also through a default: notice 20 with the advance left out) | `422` `shipping.window_invalid`, `leadDays`: `shipping.window_never_opens`, naming the advance. Equal is one day on offer                                                       | the field marked                                                                                                               | widen the advance          |
| all seven weekdays closed                                                                | `200`; no day is ever bookable                                                                                                                                                  | "no dates", and every order by this method refused with `400` `checkout.delivery_date_unavailable`: **dead end** for the buyer | open a day                 |
| over 365, a weekday 7, a date not ten characters                                         | `400`                                                                                                                                                                           |                                                                                                                                |                            |
| an unknown zone, `25:00`, a holiday that is no date (`not-a-date`)                       | `422` `shipping.window_invalid`, the field with a message key (`shipping.window_timezone`, `shipping.time_malformed`, `shipping.window_holidays`) told in the reader's language |                                                                                                                                | correct                    |
| method gone                                                                              | `404` `shipping.method_not_found`                                                                                                                                               |                                                                                                                                |                            |
| a second click                                                                           | `200`, the same                                                                                                                                                                 |                                                                                                                                |                            |
| two people save                                                                          | the last whole form wins                                                                                                                                                        | the other's holidays are gone                                                                                                  | reload first               |
| a calendar of another kind (not Gregorian)                                               | dates go and come as Gregorian `yyyy-mm-dd`; the screen converts                                                                                                                | weekday numbers stay 0 to 6 from Sunday                                                                                        |                            |

**What else changes.** Audit `shipping.update`, `resource: window`, no values. Existing bookings stay, also on days now closed.

**Order and time.** Worked out at each question; nothing stored. A day closes at the cut-off without any job.

**Can it be taken back.** `DELETE /admin/shipping/methods/{methodId}/window` → `204`, also when there was none. Slots and bookings stay. A method that still says `requiresSlot` then refuses every order: `400` `checkout.delivery_window_missing`. Switch the flag off with it.

### J2. Give the days their hours

1. `GET /admin/shipping/methods/{methodId}/slots` → by `sortOrder` then start; an empty list says "no hours yet".
2. "Morning", 09:00 to 12:00, 10 seats → `POST /admin/shipping/methods/{methodId}/slots` → `201`, on. `weekdays` (ISO: 1 Monday to 7 Sunday) limits it to some days; empty, the default, is every day the window opens. The window's `closedWeekdays` count 0 Sunday to 6 Saturday and apply first.
3. Again for the afternoon.

**Result.** Each slot has that many seats on each bookable day it runs.

**If, and else.**

| What is different                                                                     | The answer                                                                                                                                                                                     | What the person sees                        | What they can do next                                                            |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------- |
| end not after start, `9:00`, seats below 1 or over 100 000, a weekday 0 or 8 or twice | `422` `shipping.slot_invalid` (`endTime`: `shipping.slot_ends_before_start`, `shipping.time_malformed`, `shipping.slot_capacity`, `shipping.slot_weekdays`), or `400` for what the schema sees |                                             | correct                                                                          |
| a slot over midnight                                                                  | refused: end must be after start as text                                                                                                                                                       |                                             | two slots                                                                        |
| overlapping or twin slots; a second click                                             | `201` twice: nothing is unique                                                                                                                                                                 | double the seats, twice in the buyer's list | delete one before anybody books                                                  |
| a day with other hours (short Friday)                                                 | a slot with `weekdays: [5]` and others without Friday                                                                                                                                          |                                             | a buyer who books it on another day: `400` `checkout.delivery_slot_not_that_day` |
| method gone                                                                           | `404`                                                                                                                                                                                          |                                             |                                                                                  |

**What else changes.** Audit `shipping.create`, `resource: slot`.

**Can it be taken back.** J4.

### J3. See next week

**Where they are.** The calendar tab, Monday morning.

1. `GET /admin/shipping/methods/{methodId}/availability` → `windowConfigured`, `timezone`, and for each bookable date every slot that runs on that weekday, those switched off as well, with `weekdays`, `capacity`, `booked`, `remaining`.
2. A red cell: `remaining` below nought, more promised than held.

**Result.** The operator knows where to call.

**If, and else.**

| What is different                                                                             | The answer                                | What the person sees                                  | What they can do next                                                                                      |
| --------------------------------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| no window                                                                                     | `200`, `windowConfigured: false`, no days | "Set the days first"                                  | J1                                                                                                         |
| a window, no slots                                                                            | days with empty lists                     |                                                       | J2                                                                                                         |
| **today, past the cut-off; a day closed after bookings were taken; a day beyond the advance** | not in the list, as it is not bookable    | the deliveries of those days are not on this calendar | `GET /admin/orders/deliveries` lists them (#348)                                                           |
| who booked                                                                                    | not told here: numbers only               |                                                       | `GET /admin/orders/deliveries`, by day ([working an order](../11-order-desk/working-an-order.md) J4, #348) |
| left open all morning                                                                         | old numbers; nothing is pushed            |                                                       | reload                                                                                                     |

**What else changes.** Nothing. **Order and time.** Counted from rows at that moment. **Can it be taken back.** A read.

### J4. Fewer seats, other hours, no more hours

1. A driver is ill → `PATCH /admin/shipping/slots/{slotId}` `{capacity: 3}` → `200` with the slot and, if some day from today on (in the method's zone) now holds more, `overSubscribed: [{date, booked, capacity}]`. The absence of the list means "nothing to worry about".
2. Not this hour any more → `{enabled: false}`: no new bookings, the old ones stay.
3. For good → `DELETE /admin/shipping/slots/{slotId}` → `204`, or `409` `shipping.slot_booked` while a delivery is still to come on it: switch it off, and delete it after the last one.

**Result.** 1: no more bookings on the over-full days; nobody is told, nobody is moved. 3: the slot and its past and released bookings. Those orders keep their date and lose the hour.

**If, and else.**

| What is different                                                                   | The answer                                                                                                       | What the person sees                            | What they can do next |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | --------------------- |
| only `endTime` is sent, before the stored start (or the start after the stored end) | `422` `shipping.slot_invalid`, `endTime`: `shipping.slot_ends_before_start`: the slot is judged as it will stand | the field marked                                | correct               |
| hours changed under bookings                                                        | `200`, no list                                                                                                   | people promised nine are now at eleven; no mail | call them             |
| seats put up                                                                        | `200`                                                                                                            |                                                 |                       |
| slot gone, unknown                                                                  | `404` `shipping.slot_not_found`                                                                                  |                                                 | reload                |
| a colleague deletes it between the read and the write of a change                   | a bare `500` (from the code: the row is looked up, then updated)                                                 |                                                 | reload                |
| a colleague's draft takes the last seat at the same moment                          | one lock per slot and day decides: booked before, counted; after, refused `409` `checkout.delivery_slot_full`    |                                                 |                       |
| an order with the deleted slot is cancelled                                         | nothing to release; works                                                                                        |                                                 |                       |

**What else changes.** Audit `shipping.update` or `.delete`, `resource: slot`.

**Order and time.** A seat is taken in the same transaction as the order and given back in the same one as its cancellation [src/services/order/workflow/effects.ts:286-298].

**Can it be taken back.** Seats and hours yes; a deletion no: making the slot anew does not bring a booking back, and the new one looks empty. Prefer `enabled: false`.

## Seen as a product

1. **Fixed (F-203):** the checkout takes `deliverySlotId`, `deliveryDate` and `deliveryFormAnswers`, and the public offer names its form (`formSlug`). Told from the buyer's side in [checkout](../12-buying/checkout.md) (`src/models/checkout/checkout.schemas.ts`, `src/services/shipping/delivery-window.service.ts`).
2. **Fixed (F-492):** a slot is judged as it will stand: moving the start alone past the stored end is refused (`src/services/shipping/shipping-admin.service.ts` `updateShippingSlot`).
3. **Fixed (F-493):** a notice longer than the days booking is open is refused (`shipping.window_never_opens`). Equal is one day on offer (`src/services/shipping/shipping-admin.service.ts` `assertWindowValid`).
4. **Fixed (F-147):** a slot, or a method, with a live booking for today or later (in the method's zone) is not deleted: `409` `shipping.slot_booked` / `shipping.method_booked`, decided under a lock on the row (`src/repositories/shipping/slot.repository.ts` `deleteSlotUnlessBooked`).
5. **Fixed (F-636):** the fields of `shipping.window_invalid` and `shipping.slot_invalid` hold message keys, in the reader's language (`src/services/shipping/shipping-admin.service.ts`).
6. No list "whom did this hit" for an over-full or removed hour, and no message to them.
7. The window belongs to a method and not to a zone: one courier with other days in the islands needs two methods.
8. Open: should notice skip closed days ("two working days")?

## Operations told here

| Operation                                             | Where | Scenario                                                                                                 |
| ----------------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------- |
| `GET /admin/shipping/methods/{methodId}/window`       | J1    | [scenario](../../endpoints/scenarios/admin-shipping/GET_admin_shipping_methods_methodId_window.md)       |
| `PUT /admin/shipping/methods/{methodId}/window`       | J1    | [scenario](../../endpoints/scenarios/admin-shipping/PUT_admin_shipping_methods_methodId_window.md)       |
| `DELETE /admin/shipping/methods/{methodId}/window`    | J1    | [scenario](../../endpoints/scenarios/admin-shipping/DELETE_admin_shipping_methods_methodId_window.md)    |
| `GET /admin/shipping/methods/{methodId}/slots`        | J2    | [scenario](../../endpoints/scenarios/admin-shipping/GET_admin_shipping_methods_methodId_slots.md)        |
| `POST /admin/shipping/methods/{methodId}/slots`       | J2    | [scenario](../../endpoints/scenarios/admin-shipping/POST_admin_shipping_methods_methodId_slots.md)       |
| `GET /admin/shipping/methods/{methodId}/availability` | J3    | [scenario](../../endpoints/scenarios/admin-shipping/GET_admin_shipping_methods_methodId_availability.md) |
| `PATCH /admin/shipping/slots/{slotId}`                | J4    | [scenario](../../endpoints/scenarios/admin-shipping/PATCH_admin_shipping_slots_slotId.md)                |
| `DELETE /admin/shipping/slots/{slotId}`               | J4    | [scenario](../../endpoints/scenarios/admin-shipping/DELETE_admin_shipping_slots_slotId.md)               |
