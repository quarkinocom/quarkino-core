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
  Open --> Closed : the next sweep, at once again
```

## Journeys

### J1. The bookkeeper closes last month's orders

**Where they are.** One delivered order, "Close".

1. `POST /admin/orders/{id}/close` → 200 with the order, `closedAt` and who.
2. From here the edit page is grey with `order_close.edit_closed` ([editing](editing-a-placed-order.md)).
3. There is no bulk close. A whole month is the sweep's work: the owner sets the number of days and 200 orders a day go at most.

**Result.** Frozen: lines and address. **Not frozen**: the refund and the status moves (a terminal state has none on the seeded graph), the release of a code, a recorded payment, a handover.

**If, and else.**

| What is different            | Answer                                        | What the person sees                     | What next             |
| ---------------------------- | --------------------------------------------- | ---------------------------------------- | --------------------- |
| Not finished                 | 409 `order_close.not_finished` with the state | —                                        | Finish it             |
| The state is no longer known | 409 `order_close.state_unknown`               | —                                        | The owner restores it |
| Already closed, second click | 409 `order_close.already_closed`              | Done                                     | —                     |
| Two at the same moment       | 200 and 200; the second name stands           | —                                        | —                     |
| Unknown, other organisation  | 404 `order.not_found`                         | —                                        | —                     |
| The sweep is set to 90 days  | —                                             | "Closed by the system" with its own name | —                     |

**What else changes.** Audit `OrderClose` (by the sweep: no person, `automatic: true`, the number of days). No mail; the customer sees nothing.

**Order and time.** The sweep counts from the event of the final state, or from the last change if there is none. It runs while `checkout` is on. **Can it be taken back.** J2.

### J2. The customer proves that the address on the invoice is wrong

**Where they are.** A closed order. Somebody with the power.

1. `GET /admin/orders/{id}/reopens` → earlier reopens, oldest first: who, why, when it had been closed.
2. "Reopen" → `POST /admin/orders/{id}/reopen` `{reason}` → 200, open.
3. They try to edit, and meet the next door: the state is terminal, so lines and address answer 409 `order_desk.edit_terminal`. What the reopen truly frees is only the flag.

**Result.** Open, and a row with the reason that is never deleted.

**If, and else.**

| What is different                      | Answer                                         | What the person sees | What next                             |
| -------------------------------------- | ---------------------------------------------- | -------------------- | ------------------------------------- |
| No reason / spaces                     | 400 / 422 `order_close.reopen_reason_required` | —                    | —                                     |
| Not closed, second click               | 409 `order_close.not_closed`                   | —                    | —                                     |
| Without the power                      | 403                                            | No button            | —                                     |
| Reopens of an unknown or foreign order | 200, empty                                     | "Never reopened"     | Elsewhere it is 404                   |
| The sweep is on                        | Closed again within a day                      | "It closed itself"   | **Dead end** while the setting stands |
| Two at the same moment                 | 200 and 200, two rows                          | —                    | —                                     |

**What else changes.** Audit with the reason. No mail. **Order and time.** Above. **Can it be taken back.** Close again; the row stays.

## Seen as a product

1. **Found (checked):** a reopened order is closed again by the next sweep, since the day it was finished has not moved (src/services/order/order-close-sweep.service.ts:91-93) and reopens are not looked at.
2. **Found (checked):** reopening a terminal order frees nothing on the edit page: `edit_terminal` follows `edit_closed` (src/services/order/order-edit.service.ts:96, 119), and only terminal orders can be closed (src/services/order/order-close.service.ts). The power has no effect on the seeded graph. Decide what a reopen is for.
3. **Found (checked):** the sweep takes the 200 oldest by creation and skips the not yet due **inside** that set (src/services/order/order-close-sweep.service.ts:67-93): orders due behind 200 old ones that finished late wait longer than the setting says.
4. **Found (checked):** the close is read-then-write, not claimed (src/services/order/order-close.service.ts, `closeOrder`): two closes both answer 200, and a close may overwrite the first one's name.
5. **Found (checked):** money still moves on a closed order: code release (src/services/coupon/coupon-release.service.ts:114) and recorded payments (src/services/order/order-payment-record.service.ts:106) do not ask. The settled period is not settled.
6. Reopens of a foreign order answer an empty 200 where every other read answers 404.
7. The list of orders has no "closed" filter and no bulk close.
8. The handler asks its reach with `orders.close.create`, which is not in the permission catalogue.

## Operations told here

| Operation                        | Journey | Scenario document                                                                 |
| -------------------------------- | ------- | --------------------------------------------------------------------------------- |
| `POST /admin/orders/{id}/close`  | J1      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_id_close.md)  |
| `POST /admin/orders/{id}/reopen` | J2      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_id_reopen.md) |
| `GET /admin/orders/{id}/reopens` | J2      | [scenario](../../endpoints/scenarios/admin-orders/GET_admin_orders_id_reopens.md) |
