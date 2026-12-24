# Closing and reopening

Closing says: this order belongs to a settled period, do not touch it. It is not a state; a delivered order is delivered whether closed or not. It is undone only by somebody with a separate power, who must say why, and the reason stays.

## Who, and what must be true first

- **Close**: `orders.process`. **Reopen**: `orders.reopen.create` (`order_reopen:manage`, in no ordinary role). **Read the reopens**: `orders.view`.
- The order is in a terminal state: delivered, cancelled or refunded on the seeded graph.
- Setting `order_close_after_days`: empty by default, which means "by hand only". With a number, a daily sweep closes.

## The map

```mermaid
stateDiagram-v2
  [*] --> Open
  Open --> Closed : close, only in a terminal state
  Open --> Closed : daily sweep, n days after the end
  Closed --> Open : reopen, with a reason
  Open --> Closed : daily sweep, n days after the reopen
```

## Journeys

### J1. The bookkeeper closes last month's orders

**Where they are.** One delivered order, "Close".

1. `POST /admin/orders/{id}/close` → 200 with the order, `closedAt` and who.
2. From here the edit page is grey with `order_close.edit_closed` ([editing](editing-a-placed-order.md)).
3. There is no bulk close. A whole month is the sweep's work: the owner sets the number of days and 200 orders a day go at most.

**Result.** Frozen: lines and address. Also the release of a code and a recorded payment. **Not frozen**: the refund and the status moves (a terminal state has none on the seeded graph), a handover.

**If, and else.**

| What is different            | Answer                                                          | What the person sees                     | What next             |
| ---------------------------- | --------------------------------------------------------------- | ---------------------------------------- | --------------------- |
| Not finished                 | 409 `order_close.not_finished` with the state                   | —                                        | Finish it             |
| The state is no longer known | 409 `order_close.state_unknown`                                 | —                                        | The owner restores it |
| Already closed, second click | 409 `order_close.already_closed`                                | Done                                     | —                     |
| Two at the same moment       | 200 and 409 `order_close.already_closed`; the first name stands | Done                                     | —                     |
| Unknown, other organisation  | 404 `order.not_found`                                           | —                                        | —                     |
| The sweep is set to 90 days  | —                                                               | "Closed by the system" with its own name | —                     |

**What else changes.** Audit `OrderClose` (by the sweep: no person, `automatic: true`, the number of days). No mail; the customer sees nothing.

**Order and time.** The sweep counts from the event of the final state, or from the last change if there is none, and again from a reopen. It runs while `checkout` is on. **Can it be taken back.** J2.

### J2. The customer proves that the address on the invoice is wrong

**Where they are.** A closed order. Somebody with the power.

1. `GET /admin/orders/{id}/reopens` → earlier reopens, oldest first: who, why, when it had been closed.
2. "Reopen" → `POST /admin/orders/{id}/reopen` `{reason}` → 200, open.
3. They correct the address: `PUT /admin/orders/{id}/address` → 200. Money received by hand may be given back and recorded ([refunds J3](refunds.md)); a new recorded payment is still 409 `order_payment.order_ended`, because the order is still in its terminal state. The lines stay as they are, 409 `order_desk.edit_terminal`: finished goods and settled money are changed by a return or a refund.

**Result.** Open, and a row with the reason that is never deleted.

**If, and else.**

| What is different                      | Answer                                                                | What the person sees | What next                      |
| -------------------------------------- | --------------------------------------------------------------------- | -------------------- | ------------------------------ |
| No reason / spaces                     | 400 / 422 `order_close.reopen_reason_required`                        | —                    | —                              |
| Not closed, second click               | 409 `order_close.not_closed`                                          | —                    | —                              |
| Without the power                      | 403                                                                   | No button            | —                              |
| Reopens of an unknown or foreign order | 200, empty                                                            | "Never reopened"     | Elsewhere it is 404            |
| The sweep is on                        | Closed again when the full number of days has passed since the reopen | "It closed itself"   | Reopen again if it took longer |
| Two at the same moment                 | 200 and 200, two rows                                                 | —                    | —                              |

**What else changes.** Audit with the reason. No mail. **Order and time.** Above. **Can it be taken back.** Close again; the row stays.

## Seen as a product

1. **Fixed (F-508):** a reopen starts the window of the sweep again.
2. **Fixed (F-200):** a reopened order takes a corrected address. Its lines stay closed to edits.
3. **Fixed (F-509):** the sweep selects the due orders by their due date in the query (a terminal event or last change older than the cutoff, no reopen inside the window) and pages on past those the exact test refuses, so orders due behind 200 not yet due are closed on the setting's schedule (`runDueOrderCloses`, `src/services/order/order-close-sweep.service.ts`).
4. **Fixed (F-510):** the close is claimed: the write names the open order it expects, so of two closes at once one stamps it and the other answers 409 `order_close.already_closed`; the first one's name and time are never overwritten (`closeOrder`, `src/services/order/order-close.service.ts`).
5. **Fixed (F-112):** the release of a code and a recorded payment refuse a closed order.
6. Reopens of a foreign order answer an empty 200 where every other read answers 404.
7. The list of orders has no "closed" filter and no bulk close.
8. **Fixed (F-641):** the close handler asks its reach with `orders.process`, the permission its route declares; it asked `orders.close.create`, which is not in the permission catalogue (`postAdminOrderClose`, `src/controllers/order/admin-order.controller.ts`).

## Operations told here

| Operation                        | Journey | Scenario document                                                                 |
| -------------------------------- | ------- | --------------------------------------------------------------------------------- |
| `POST /admin/orders/{id}/close`  | J1      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_id_close.md)  |
| `POST /admin/orders/{id}/reopen` | J2      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_id_reopen.md) |
| `GET /admin/orders/{id}/reopens` | J2      | [scenario](../../endpoints/scenarios/admin-orders/GET_admin_orders_id_reopens.md) |
