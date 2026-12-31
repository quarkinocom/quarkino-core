# Working an order

Finding one order among many, reading it, moving it to its next state, and writing down who took the goods. This is the daily work of whoever packs, ships and answers "where is it".

## Who, and what must be true first

- **List**: `orders.list`. **One order**: `orders.view`. **Move**: `orders.edit` at the door, then the move's own capability (`orders:manage` on the seeded graph). **Handover**: `orders.process`.
- Switch `checkout`. The moves come from [the workflow](order-workflow.md).
- Moving many orders at once is another door (`orders/advance`), told in [03-governance](../03-governance/README.md). It sends no mail to customers.

## The map

```mermaid
flowchart TD
  A["Order list"] --> B["One order"]
  B --> C{"Move to a state"}
  C -->|"no such move"| X["409 order.invalid_status_transition, names the allowed ones"]
  C -->|"not by hand"| Y["403 order.transition_not_manual"]
  C -->|"guard says no"| Z["422 with the guard's reason"]
  C -->|"cancel, with a reason"| D["cancelled: stock back, card refunded, hand-taken money due"]
  C -->|"moved"| E["State, effects, event, mail"]
  B --> H["Record the handover"]
  H --> I["Who, when and by whom; the state stays"]
```

## Journeys

### J1. An operator finds the order a customer is asking about

**Where they are.** "Orders". The newest first, drafts among them.

1. `GET /admin/orders/?q=…` searches the order number, the email or phone the order was placed with, the tracking code and the invoice number. The order number is found in Persian and Arabic digits too. A phone is found however it is typed: with the zero, without it, in Persian digits, or a part of it. Not the customer's name, not the phone on the delivery address, not a product.
2. They narrow by `status` (a state key), by created, paid or updated date, and sort by created, total, number or paid date.
3. The page shows one row per order: number, state, payment, total, date, and `deliverySlot`, the day and hours it is booked for (#348).
4. They click: `GET /admin/orders/{id}` → the order with its lines (each with `lineTotalCents`, what it is charged: the agreed price where there is one, times the quantity), addresses, events (each `{type, message, note, createdAt}`: `message` in the reader's language, made when it is read, an event stored before #312 keeping its English sentence; `note` what an operator typed on the move, staff only and never the customer's, F-065), totals and, for staff only, `handedOverTo`, `handedOverByUserId`, `refundSupported`, `customerUserId` (null for a guest), the consent (`consentAcceptedAt`, `consentDocVersion`, `consentChannel`, `consentRecordedByUserId`: on an order an operator finalised, what they gave then; the last two are null where the customer agreed at the checkout, all four on an unfinished draft) and `refunds` (every refund, oldest first, the refused ones too: how much, where it went, how it is known, the gateway's reference and refusal, and who recorded or decided it, [refunds](refunds.md) J4); beside it `labels`, `availableMoves` (the moves from this state that the reader's capabilities allow, each `{status, label, key}`, none on a closed order) and `payment` (the paid attempt, else the latest, else null). Every order read, the list included, carries `agreedTerms`: `{key, version, versionId, effectiveAt}` of the terms version the order was placed under, null when the instance names no document or has none published, on every order placed before orders recorded it, and on every order finalised at the desk, whose text is the `consentDocVersion` the operator wrote. The panel opens that text from `GET /admin/documents/{key}`, whose versions carry the `id` that `versionId` names ([terms documents](../12-buying/terms-documents.md)).

**Result.** The order is on the screen. Nothing changed.

**If, and else.**

| What is different                                                                             | Answer                           | What the person sees                        | What next                                                                                    |
| --------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Nobody ordered yet                                                                            | 200, empty, `total` 0            | An empty list with "write one" for who may  | [Starting a draft](starting-a-draft.md)                                                      |
| The customer gives a name only                                                                | 200, empty                       | "Nothing found"                             | Find the person first ([02-people](../02-people/README.md)), then the email here             |
| An unknown sort or a wrong date                                                               | 400                              | —                                           | Use the offered ones                                                                         |
| A state was removed from the graph since the filter was saved                                 | 200, empty                       | Nothing                                     | Clear the filter                                                                             |
| `createdBy` (the operator who wrote it) names anybody but oneself, without `supervision.list` | 403 `authz.supervision_required` | Refused                                     | Ask a supervisor. `ownerId` (the **customer** who bought) is open to whoever may list orders |
| Order of another organisation, or wrong id                                                    | 404 `order.not_found`            | —                                           | —                                                                                            |
| The number begins with `DRAFT-`                                                               | 200                              | A draft in the list, with a long number     | The draft page, not this one                                                                 |
| Session ended while typing                                                                    | 401                              | Sign in; the query stays in the address bar | —                                                                                            |

**What else changes.** Nothing; reading is not audited.

**Order and time.** Two pages read a moment apart may repeat or skip a row when an order arrives in between. **Can it be taken back.** —

### J2. The packer sends a paid order out

**Where they are.** One paid order, the parcel is ready.

1. "Hand to courier" → `PATCH /admin/orders/{id}/status` `{status: "handed_to_courier", trackingCode, estimatedDeliveryAt, note, expectedState?}` and an optional `Idempotency-Key` → 200 with the order. `expectedState` is the state the page read; an order no longer in it answers 409 `common.changed_since_read` and nothing is written.
2. The move snapshots the tracking data, writes one event with the operator's id and the note, and the customer gets `order.handed_to_courier` with the code.
3. Later: `shipped`, `out_for_delivery`, `delivered`, the same call. `delivered` is the end and credits cash-back to the customer's wallet, where that is configured ([13-money](../13-money/README.md)).
4. The list of buttons is the read's `availableMoves`, each named by `localizedLabel`: the workflow's moves from the order's state that the operator's capabilities allow, finalising a draft left out. An owner's custom move appears by itself. A guard may still refuse a move that is listed.

**Result.** The state, the tracking fields, an event, an audit row `OrderStatusChange`.

**If, and else.**

| What is different                              | Answer                                                                                                                 | What the person sees                               | What next                                                                                 |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Jump over a state, `paid` → `delivered`        | 409 `order.invalid_status_transition` with `allowed`                                                                   | The allowed ones by name                           | One step at a time                                                                        |
| "Mark as paid"                                 | 403 `order.transition_not_manual`                                                                                      | That button must not exist                         | [Record the payment](taking-the-money.md)                                                 |
| Operator lacks the move's capability           | 403 `order.transition_capability_required`                                                                             | —                                                  | Somebody else                                                                             |
| The state is no longer in the graph            | 409 `order.state_retired`                                                                                              | The order is readable and cannot move              | **Dead end** here; the owner restores the state                                           |
| A colleague moved it a second earlier          | 409 `order.state_moved`; with `expectedState`, 409 `common.changed_since_read`                                         | "It has moved, look again"                         | Re-read                                                                                   |
| Second click                                   | 409 `order.invalid_status_transition`; with the same `Idempotency-Key`, the first answer (`Idempotent-Replayed: true`) | The first worked                                   | Treat as success after reading                                                            |
| Network lost after the call                    | Nothing heard                                                                                                          | —                                                  | Read the order before trying again; a retry gives 409, no second mail                     |
| **Cancel** an order, unpaid or paid            | 200 with `reason`; 422 `order.cancel_reason_required` without                                                          | A field for why, kept on the order                 | A card is refunded first. Money received by hand is [given back and recorded](refunds.md) |
| Cancel an order with a deposit on it           | 422 `order.cancel_deposit_held`                                                                                        | —                                                  | [Give the deposit back](refunds.md), then cancel                                          |
| Cancel a selection in bulk                     | Each fails, `order.cancel_must_confirm`                                                                                | —                                                  | One at a time                                                                             |
| Refund by choosing `refunded`                  | The same as [refunds](refunds.md)                                                                                      | —                                                  | —                                                                                         |
| `refunded` when money was received by hand     | 422 `order.refund_return_by_hand_first` with `amount`                                                                  | —                                                  | [Refunds J3](refunds.md)                                                                  |
| `cancelled` as the move for a dispatched order | 409, no such move                                                                                                      | —                                                  | Returns are in 12-buying                                                                  |
| A date that is not a date                      | 400 from the schema; 409 `order.invalid_eta` if it passes it                                                           | —                                                  | —                                                                                         |
| Tracking code left out / sent as null          | Unchanged / cleared                                                                                                    | —                                                  | —                                                                                         |
| The order is closed                            | 200: closing does not stop moves (a terminal state has none on the seeded graph); the read lists no `availableMoves`   | —                                                  | —                                                                                         |
| An effect of the move fails inside             | 500, nothing written                                                                                                   | —                                                  | Try again; a developer if it repeats                                                      |
| The mail fails after the move                  | **200**                                                                                                                | The order has moved and the customer knows nothing | Nothing tells anybody; look at the notification log                                       |

**What else changes.** Event `commerce.order.stateChanged`; the effect ledger has one row per effect run; mail in the order's locale unless the order was silenced at the desk; the customer's own page and tracker change; reports that count states change.

**Order and time.** Guards are asked, then the gateway (if the move calls it), then the claim on the state. Between the guard and the claim a second move may win; the loser writes nothing. A bulk run and one press on the same order: the same rule.

**Can it be taken back.** Only if the owner drew an edge back. The mail cannot be unsent.

### J3. Two people hand a piece over at the counter and the desk writes it down

**Where they are.** A paid order that goes to a person and not to a courier.

1. "Handed over" → `POST /admin/orders/{id}/handover` with `handedOverTo` and, if it was earlier, `handedOverAt` → 200 with the staff view of the order.
2. The giver is the operator who is signed in. It cannot be typed.
3. The time is shown to the customer on their order; **the name is not**.

**Result.** Three facts: who gave, who received, when. The state stays as it was: to finish the order they still press the move to "delivered".

**If, and else.**

| What is different                    | Answer                                             | What the person sees            | What next                              |
| ------------------------------------ | -------------------------------------------------- | ------------------------------- | -------------------------------------- |
| Empty recipient / spaces             | 400 / 422 `order_desk.handover_recipient_required` | Field marked                    | —                                      |
| Time in the future                   | 422 `order_desk.handed_over_at_future`             | —                               | —                                      |
| Earlier than the back-dating bound   | 422 `order_desk.handed_over_at_too_old`            | "30 days" by default            | The owner may widen it                 |
| Time not readable                    | 422 `order_desk.handed_over_at_invalid`            | —                               | —                                      |
| It is a draft                        | 409 `order_desk.handover_not_placed`               | —                               | Finalise first                         |
| The name was wrong                   | 200, the second overwrites                         | The new name                    | History says it changed, not from what |
| Order is unpaid, cancelled or closed | **200**                                            | A handover on a cancelled order | See Seen as a product 4                |
| Two operators at once                | 200 and 200                                        | The second stands               | —                                      |

**What else changes.** Audit row, without the name. A change record that says the recipient "changed", without its value, because it is a third party's name. No mail, no stock.

**Order and time.** May be written before or after the move to delivered. **Can it be taken back.** Corrected, never removed.

### J4. The packer asks what goes out tomorrow

**Where they are.** "Deliveries", a day or a week.

1. `GET /admin/orders/deliveries?from=2027-03-05&to=2027-03-05` (and `methodId`, `page`, `pageSize`) → 200: each booked seat by day and hour, with its method, its band, whom and where it goes to (`recipient`, `phone`, `city`, `address`, from the address the order froze; null where it has none, #358; `secondPhone`, `latitude`, `longitude` for the courier; and `divisionId`, `cityName`, `provinceName`, its place, named in the operator's language) and the order that holds it (`id`, `orderNumber`, `status`, `paymentStatus`).
2. They open an order for the answers to the method's form.

**Result.** The round is known. Nothing changed.

**If, and else.**

| What is different                                   | Answer                                           | What the person sees | What next       |
| --------------------------------------------------- | ------------------------------------------------ | -------------------- | --------------- |
| The day was closed, or the band switched off, since | 200, the seats booked before are there           | Whoever is waiting   | Call them       |
| An order was cancelled                              | Its seat was released and is not listed          | —                    | —               |
| An order whose method has no calendar               | Not listed: it has no seat                       | —                    | The orders list |
| An order not paid yet                               | Listed, with its `status`                        | "Not paid"           | Leave it out    |
| Backwards, no such day, or more than 92 days        | 422 `order.deliveries_range_invalid` with `days` | The range marked     | A shorter one   |
| Another organisation's orders                       | Not listed                                       | —                    | —               |
| May not list orders                                 | 403                                              | —                    | —               |

**What else changes.** Nothing. **Order and time.** A seat booked while the page is open shows on the next read. **Can it be taken back.** —

## Seen as a product

1. **Fixed (F-199):** an operator cancels one order from its own page, with a reason. A bulk run does not cancel, and `cancelled` is not among the states it offers (#358).
2. **Fixed (F-516):** the order read carries `availableMoves` (the moves from its state the reader's capabilities allow, none on a closed order) and `payment` (the paid attempt, else the latest, else null) (`describeOrderForAdmin`, src/services/order/order-admin.service.ts:107-140). The moves carry no reasons: a guard may still refuse one that is listed.
3. **Fixed (F-640):** the scenario document of `PATCH /admin/orders/{id}/status` says the move runs as the named operator behind `orders.edit`, as the code does.
4. Handover accepts cancelled and unpaid orders. Decide whether that is wanted.
5. The list mixes drafts with orders and has no "everything except drafts". Decide: a default filter.
6. The search does not know the customer's name or phone, which is what a caller says first.
7. A 200 after a move says nothing about the mail. A row "customer told: yes / failed" on the order would.
8. **Fixed (F-641):** each handler asks the reach of the permission its own route declares: the move `orders.edit`, the handover `orders.process` (`patchAdminOrderStatus`, `postAdminOrderHandover`, src/controllers/order/admin-order.controller.ts), so a grant wide under another permission no longer reaches another organisation's order.
9. **Fixed (#348):** the list, the order and a draft say the booked seat (`deliverySlot`; a draft's is the one chosen, as its seat is booked at finalising, #358), the desk's choice (`shippingMethodId`, `shippingMethodKey`, `deliverySlotId`, `deliveryDate`), every code (`couponCodes`), and each line's `netCents` and `taxCents`. The order and a draft also give the answers to the method's form; the list does not, as they are personal. J4 lists a day's deliveries.
10. **Fixed (F-517):** `ownerId` on this list is the customer and is open to whoever may list orders; only `createdBy` (a colleague) needs `supervision.list` to name anybody but oneself (`freeToNameOthers: ["ownerId"]`, src/routes/admin/orders.routes.ts:180-185; `orderAdminListQuerySchema`, src/models/order/order.schemas.ts).

## Operations told here

| Operation                          | Journey | Scenario document                                                                   |
| ---------------------------------- | ------- | ----------------------------------------------------------------------------------- |
| `GET /admin/orders/`               | J1      | [scenario](../../endpoints/scenarios/admin-orders/GET_admin_orders.md)              |
| `GET /admin/orders/deliveries`     | J4      | [scenario](../../endpoints/scenarios/admin-orders/GET_admin_orders_deliveries.md)   |
| `GET /admin/orders/{id}`           | J1      | [scenario](../../endpoints/scenarios/admin-orders/GET_admin_orders_id.md)           |
| `PATCH /admin/orders/{id}/status`  | J2      | [scenario](../../endpoints/scenarios/admin-orders/PATCH_admin_orders_id_status.md)  |
| `POST /admin/orders/{id}/handover` | J3      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_id_handover.md) |
