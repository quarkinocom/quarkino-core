# Editing a placed order

The customer calls after ordering: one more piece, one fewer, the house number is wrong, the code should not have been used. The order is not computed again, its amounts are **moved**: the figures it was agreed on stay what they were.

## Who, and what must be true first

- **Ask what may be edited**: `orders.view`. **Lines and address**: `orders.edit`. **Give a code back**: `coupons.release.create`, the capability `coupon_release:manage`.
- The order's state decides, by its flags and not by its name: closed, unknown, terminal or fulfilled states refuse; an issued invoice refuses everything that changes the amount.
- On the seeded graph the invoice is issued by the payment. **From `paid` on, the lines cannot be changed**, only the address. Before payment both can.

## The map

```mermaid
flowchart TD
  P["GET edit-policy"] --> C{"Closed?"}
  C -->|"yes"| X1["order_close.edit_closed"]
  C -->|"no"| S{"State known, not terminal?"}
  S -->|"unknown"| X2["order_desk.edit_state_unknown"]
  S -->|"terminal"| X3["order_desk.edit_terminal"]
  S -->|"yes"| F{"Fulfilled?"}
  F -->|"yes"| X4["edit_lines_frozen, edit_address_frozen"]
  F -->|"no"| A["Address may be corrected"]
  F -->|"no"| I{"Invoice issued?"}
  I -->|"yes"| X5["409 order_desk.edit_invoiced"]
  I -->|"no"| L["Lines may change: owed or refundable follows"]
```

## Journeys

### J1. The operator asks what is still possible, and corrects the address

**Where they are.** One order, "Edit".

1. `GET /admin/orders/{id}/edit-policy` → the policy (which buttons, and the reason for each that is grey) and `owedCents` / `refundableCents`.
2. `PUT /admin/orders/{id}/address` with the whole address → 200 with the order.
3. The customer gets `order.edited`, "address corrected", unless the order is silent.

**Result.** A new destination. Tax, fee, courier and amounts are the old ones, also when the country changed.

**If, and else.**

| What is different            | Answer                                                           | What the person sees         | What next                                         |
| ---------------------------- | ---------------------------------------------------------------- | ---------------------------- | ------------------------------------------------- |
| The parcel has gone          | 409 `order_desk.edit_address_frozen`                             | Grey button with that reason | Call the courier                                  |
| Finished or cancelled        | 409 `order_desk.edit_terminal`                                   | —                            | —                                                 |
| Closed                       | 409 `order_close.edit_closed`                                    | —                            | [Reopen](closing-and-reopening.md)                |
| State removed from the graph | 409 `order_desk.edit_state_unknown`                              | —                            | The owner                                         |
| `address: null`              | **200**, nothing cleared, and the customer is mailed "corrected" | The old address              | Seen as a product 5                               |
| Another country              | 200, old tax                                                     | Nothing warns                | Look at the tax by hand                           |
| Two operators at once        | 200 and 200, the second stands                                   | There is no version here     | —                                                 |
| Second click, same address   | 200; one mail (the same summary is sent once)                    | —                            | A **second real correction** is not mailed either |
| It is a draft                | 200: not refused                                                 | —                            | Seen as a product 3                               |
| Unknown, other organisation  | 404 `order.not_found`                                            | —                            | —                                                 |

**What else changes.** Change record "address changed" without its value, because a fiscal record must not keep a copy of a person's old address. The courier is not told.

**Order and time.** The policy is a picture: a colleague may send the parcel between read and save; the save asks again. **Can it be taken back.** Type the old one in; nothing here remembers it.

### J2. One more piece on an order that waits for payment

**Where they are.** An order in `pending_payment`.

1. "Add line" → `POST /admin/orders/{id}/lines` `{productEntryId, productUnitId?, title, reference?, unitPriceCents, quantity?, kind}` → 201 `{order, settlement}`. **Title, price and kind are typed**, by anybody with `orders.edit`.
2. Subtotal, total and net rise by price × quantity. VAT, discount and fee stay.
3. The page shows "owed", which is what is not paid yet. Any live payment link now reads `amount_changed`; mint another ([taking the money](taking-the-money.md)).
4. The seeded `pending_payment` counts as stock-committed, so the piece is marked **sold** at once.

**Result.** A line, a larger total, a piece off the shelf.

**If, and else.**

| What is different                                      | Answer                                                        | What the person sees                                  | What next                                                    |
| ------------------------------------------------------ | ------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| Invoice exists                                         | 409 `order_desk.edit_invoiced`                                | The normal case after payment                         | **Dead end** in the panel: a second order for the difference |
| Fulfilled                                              | 409 `order_desk.edit_lines_frozen`                            | —                                                     | —                                                            |
| Product unknown, deleted, of another organisation      | 422 `order_desk.piece_not_sellable`                           | —                                                     | —                                                            |
| Size not chosen / wrong                                | 422 `cart.variant_required` / `order_desk.piece_not_sellable` | —                                                     | —                                                            |
| A kind nobody answers to                               | 422 on `kind`                                                 | —                                                     | —                                                            |
| **The piece is already sold or held by somebody else** | **201**                                                       | A line without a piece, or another's held piece taken | Seen as a product 1                                          |
| Second click                                           | 201 again: two lines                                          | Twice the price; the piece sold once                  | J3 on one of them                                            |
| Network lost                                           | —                                                             | —                                                     | Read before retrying                                         |

**What else changes.** Audit `OrderEdited` with what is owed, change history with the old totals, mail `order.edited` "added …" in English words inside the order's language.

**Order and time.** The amounts move by atomic increments, so two edits at once both count. A payment started before the edit is for the old amount: it arrives, is less than owed, and the review queue or the part payment follows ([13-money](../13-money/README.md)). **Can it be taken back.** J3.

### J3. One piece fewer

1. `DELETE /admin/orders/{id}/lines/{lineId}` → 200 `{order, settlement}`. Totals fall by the line's catalogue price × quantity. A sold piece goes back on the shelf, a held one is released.

**Where they are.** The same order. **Result.** One line fewer; "refundable" if more was paid than is now owed. No money moves.

**If, and else.**

| What is different            | Answer                              | What the person sees     | What next                  |
| ---------------------------- | ----------------------------------- | ------------------------ | -------------------------- |
| The last line                | 409 `order_desk.lines_required`     | —                        | Cancel, which staff cannot |
| Not on the order             | 404 `order_desk.line_not_found`     | —                        | Read                       |
| The line had an agreed price | 200, **the wrong amount comes off** | A total nobody agreed on | Seen as a product 2        |
| The order has a discount     | 200, the discount stays whole       | It may exceed the goods  | —                          |
| Second click                 | 404                                 | Done                     | —                          |
| Invoice, frozen, closed      | As J2                               | —                        | —                          |

**What else changes.** Audit, history, mail "removed …". The line itself is deleted; the history knows the totals, not the line. **Order and time.** Two operators taking one of two lines at once each see two lines and both succeed: the order may end with none (checked in the code, not tried). **Can it be taken back.** Add it again, with a typed price.

### J4. The code was used by mistake and the customer wants it back

**Where they are.** A placed order with a code.

1. `POST /admin/orders/{id}/coupons/{code}/release` → 200 with the order and `restoredCents`: the code is off, its use is free again, and **the total rises** by what it was worth.

**Result.** Owed grows; the customer may use the code elsewhere.

**If, and else.**

| What is different              | Answer                                           | What the person sees    | What next                   |
| ------------------------------ | ------------------------------------------------ | ----------------------- | --------------------------- |
| It is a draft                  | 409 `coupon.release_not_a_redemption`            | —                       | Remove it in the draft      |
| Another code than the order's  | 409 `coupon.not_on_order`                        | —                       | —                           |
| Already released, second click | 200, `restoredCents` 0                           | —                       | —                           |
| The order has two codes        | 409 for the second one                           | Only the first is known | **Dead end** for the second |
| Paid, invoiced, closed         | **200**: the total no longer matches the invoice | —                       | Seen as a product 4         |
| No power                       | 403                                              | —                       | —                           |

**What else changes.** Audit `CouponReleased`, history, the code's budget. A manual discount stays. No mail. VAT is not touched.

**Order and time.** Under the order's lock; two at once give one use back. **Can it be taken back.** No way to put the code on again.

## Seen as a product

1. **Found (checked):** adding a line marks the piece sold and ignores the answer (src/services/order/order-edit.service.ts:341), outside the transaction that wrote the line. An already sold piece gives a line with nothing behind it; a piece held in a shopper's cart is taken from them. And an unpaid order that is then cancelled only releases **held** pieces (src/services/order/workflow/effects.ts:260), so this piece stays sold for ever.
2. **Found (checked):** removing a line takes off `unitPriceCents`, the catalogue's price, not `overriddenUnitPriceCents` (src/services/order/order-edit.service.ts:365), so an order with an agreed price ends on a wrong total. Net moves by the gross amount and VAT never moves (src/services/order/order-edit.service.ts:331, 375); net + VAT no longer makes the total.
3. **Found (checked):** these routes do not refuse a draft (src/services/order/order-edit.service.ts:177): with `orders.edit` alone a line goes on a draft at any typed price, with no hold, no version, without the discounts power, and unpublished products included.
4. **Found (checked):** the release of a code asks neither the invoice nor the closure (src/services/coupon/coupon-release.service.ts:114), while every other change of amount does; it knows only the order's first code (src/services/coupon/coupon-release.service.ts:135) and raises net by the whole share (line 154).
5. **Found (checked):** `address: null` is accepted, written as "unchanged", and mailed (src/services/order/order-edit.service.ts:414).
6. **Found (checked):** the mail's summary is English ("added …", "address corrected", src/services/order/order-edit.service.ts:346, 396, 415), in a system that translates everything else, and is also the key against repeats, so a second correction of an address is not mailed while the queue remembers the first job.
7. The address edit changes no tax. Decide: refuse another country, or warn.
8. The price of an added line should come from the catalogue, with the discounts power for another one. As it stands the desk's whole discount rule has a side door.
9. After an invoice there is no way to correct lines. A credit note is the missing piece.

## Operations told here

| Operation                                        | Journey | Scenario document                                                                               |
| ------------------------------------------------ | ------- | ----------------------------------------------------------------------------------------------- |
| `GET /admin/orders/{id}/edit-policy`             | J1      | [scenario](../../endpoints/scenarios/admin-orders/GET_admin_orders_id_edit-policy.md)           |
| `PUT /admin/orders/{id}/address`                 | J1      | [scenario](../../endpoints/scenarios/admin-orders/PUT_admin_orders_id_address.md)               |
| `POST /admin/orders/{id}/lines`                  | J2      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_id_lines.md)                |
| `DELETE /admin/orders/{id}/lines/{lineId}`       | J3      | [scenario](../../endpoints/scenarios/admin-orders/DELETE_admin_orders_id_lines_lineId.md)       |
| `POST /admin/orders/{id}/coupons/{code}/release` | J4      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_id_coupons_code_release.md) |
