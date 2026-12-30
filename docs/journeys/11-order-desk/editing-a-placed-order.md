# Editing a placed order

The customer calls after ordering: one more piece, one fewer, the house number is wrong, the code should not have been used. Its money is computed again under the rules **frozen on it when it was placed**: the prices agreed, the discount, the delivery fee, and the tax rates of that day, never today's.

## Who, and what must be true first

- **Ask what may be edited**: `orders.view`. **Lines and address**: `orders.edit`. **Give a code back**: `coupons.release.create`, the capability `coupon_release:manage`.
- The order's state decides, by its flags and not by its name: a draft, and closed, unknown, terminal or fulfilled states, refuse; an issued invoice refuses everything that changes the amount.
- On the seeded graph the invoice is issued by the payment. **From `paid` on, the lines cannot be changed**, only the address. Before payment both can.

## The map

```mermaid
flowchart TD
  P["GET edit-policy"] --> C{"Closed?"}
  C -->|"yes"| X1["order_close.edit_closed"]
  C -->|"no"| S{"State known, not terminal?"}
  S -->|"draft"| X6["order_desk.edit_draft"]
  S -->|"terminal, reopened"| A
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
2. `PUT /admin/orders/{id}/address` with the whole address → 200 with the order. Whole includes the map pin and `secondPhone` it had: what is not sent back is gone.
3. The customer gets `order.edited`, "corrected the delivery address" in their own language, unless the order is silent.

**Result.** A new destination. Tax, fee, courier and amounts are the old ones, also when the country changed.

**If, and else.**

| What is different                                    | Answer                                                        | What the person sees         | What next                                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------- |
| The parcel has gone                                  | 409 `order_desk.edit_address_frozen`                          | Grey button with that reason | Call the courier                                                                               |
| Finished or cancelled                                | 409 `order_desk.edit_terminal`                                | —                            | Close and [reopen](closing-and-reopening.md): the address may then be corrected, the lines not |
| Closed                                               | 409 `order_close.edit_closed`                                 | —                            | [Reopen](closing-and-reopening.md)                                                             |
| State removed from the graph                         | 409 `order_desk.edit_state_unknown`                           | —                            | The owner                                                                                      |
| `address: null`                                      | 400 `validation.failed`                                       | —                            | An address is corrected, not cleared                                                           |
| Half a map pin, or a `secondPhone` that is no number | 422 `address.location_incomplete` / `contact.phone_malformed` | The field marked             | Correct it (#66)                                                                               |
| Another country                                      | 200, old tax                                                  | Nothing warns                | Look at the tax by hand                                                                        |
| Two operators at once                                | 200 and 200, the second stands                                | There is no version here     | —                                                                                              |
| Second click, same address                           | 200; nothing is written and nobody is mailed                  | —                            | Every real correction is mailed                                                                |
| It is a draft                                        | 409 `order_desk.edit_draft`                                   | —                            | Change it on the draft                                                                         |
| Unknown, other organisation                          | 404 `order.not_found`                                         | —                            | —                                                                                              |

**What else changes.** Change record "address changed" without its value, because a fiscal record must not keep a copy of a person's old address. The courier is not told.

**Order and time.** The policy is a picture: a colleague may send the parcel between read and save; the save asks again. **Can it be taken back.** Type the old one in; nothing here remembers it.

### J2. One more piece on an order that waits for payment

**Where they are.** An order in `pending_payment`.

1. "Add line" → `POST /admin/orders/{id}/lines` `{productEntryId, productUnitId?, title, reference?, unitPriceCents, quantity?, kind}` → 201 `{order, settlement}`. **Title and kind are typed**, by anybody with `orders.edit`. So is the price where it is the catalogue's for this customer today; any other takes the desk's pricing right (`order_desk.discounts.create`), else 403 `order_desk.pricing_not_permitted` and nothing is written (#348). The audit keeps both prices.
2. The whole order is computed again: subtotal, total, net and VAT, and every line's share of them. Discount and fee stay.
3. The page shows "owed", which is what is not paid yet. Any live payment link now reads `amount_changed`; mint another ([taking the money](taking-the-money.md)).
4. The seeded `pending_payment` counts as stock-committed, so the piece is **held for this order** with the line, in one transaction: the payment sells it, a cancellation lets it go. On a paid order it is sold at once. A piece the order cannot have refuses the edit and nothing is written.

5. **What is paid and owed is written with the total** (#79). An order that was paid now reads `PARTIALLY_PAID` and owes the difference; it stays in its state, and its stock and its settling are not undone. The balance is recorded at the desk or sent as a link ([taking the money](taking-the-money.md)), or the customer pays it from their own order ([paying an order](../12-buying/paying-an-order.md), J1 and J3); any of them makes it `PAID` again. A link sent before the edit is dead, and money for an amount that was moved while the payer was at the gateway is counted: the order owes the rest.

**Result.** A line, a larger total, a piece off the shelf.

**If, and else.**

| What is different                                                           | Answer                                                                                                                    | What the person sees                      | What next                                                                                                                                                                         |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The new total is over what a money column holds (2,147,483,647 minor units) | 422 `money.amount_too_large`, nothing written                                                                             | —                                         | —                                                                                                                                                                                 |
| Invoice exists                                                              | 409 `order_desk.edit_invoiced`                                                                                            | The normal case after payment, as shipped | A second order for the difference. A shop that edits paid orders issues the invoice at dispatch: [when the invoice is issued](../../order-workflow.md#when-the-invoice-is-issued) |
| Fulfilled                                                                   | 409 `order_desk.edit_lines_frozen`                                                                                        | —                                         | —                                                                                                                                                                                 |
| Product unknown, deleted, of another organisation                           | 422 `order_desk.piece_not_sellable`                                                                                       | —                                         | —                                                                                                                                                                                 |
| Size not chosen / wrong                                                     | 422 `cart.variant_required` / `order_desk.piece_not_sellable`                                                             | —                                         | —                                                                                                                                                                                 |
| A kind nobody answers to                                                    | 422 on `kind`                                                                                                             | —                                         | —                                                                                                                                                                                 |
| **The piece is already sold or held by somebody else**                      | 409 `order_desk.piece_taken` `{reference}`, no line and no new total                                                      | Which piece                               | Another piece, or ask the holder                                                                                                                                                  |
| Second click                                                                | 201 again: two lines; with the same `Idempotency-Key`, the first answer (`Idempotent-Replayed: true`) and nothing written | Twice the price without a key             | J3 on one of them                                                                                                                                                                 |
| Network lost                                                                | —                                                                                                                         | —                                         | Read before retrying                                                                                                                                                              |

**What else changes.** Audit `OrderEdited` with what is owed, change history with the old totals, mail `order.edited` "added …" in the order's language.

**Order and time.** Each edit takes the order's lock and computes from the lines it finds, so two edits at once both count. A payment started before the edit is for the old amount: it arrives, is less than owed, and the review queue or the part payment follows ([13-money](../13-money/README.md)). **Can it be taken back.** J3.

### J3. One piece fewer

1. `DELETE /admin/orders/{id}/lines/{lineId}` → 200 `{order, settlement}`. The order is computed again without it, so what was agreed for the line comes off, with its VAT. A sold piece goes back on the shelf, a held one is released, in the same transaction as the line: where the piece cannot be returned the answer is an error, nothing has changed, and the same press works again.

**Where they are.** The same order. **Result.** One line fewer; "refundable" if more was paid than is now owed. No money moves.

What is paid and owed is written with the total (#79). An unpaid order whose deposit now covers it, or with nothing left to pay, is **settled at once**, as by a recorded payment: `PAID`, its next state, its pieces sold, its invoice. One that was paid stays paid; what it holds past its total is `settlement.refundableCents`, and the part a person took is in `moneyByHand.dueCents` ([refunds](refunds.md), J3). What a card paid past the total stays at the gateway, never sent back by the edit: `settlement.gatewayRefundableCents` says how much, and one press gives that back while the order stays paid ([refunds](refunds.md), J5). A cancel or a full refund of the order gives back the whole charge.

**If, and else.**

| What is different            | Answer                                                  | What the person sees | What next                                                                 |
| ---------------------------- | ------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------- |
| The last line                | 409 `order_desk.lines_required`                         | —                    | Cancel the order, with a reason ([working an order](working-an-order.md)) |
| Not on the order             | 404 `order_desk.line_not_found`                         | —                    | Read                                                                      |
| The line had an agreed price | 200, the agreed price comes off                         | —                    | —                                                                         |
| The order has a discount     | 200, the discount stays, up to what the goods are worth | —                    | —                                                                         |
| Second click                 | 404                                                     | Done                 | —                                                                         |
| Invoice, frozen, closed      | As J2                                                   | —                    | —                                                                         |

**What else changes.** Audit, history, mail "removed …". The line itself is deleted; the history knows the totals, not the line. **Order and time.** Two operators taking one of two lines at once: the second is told the last line cannot go. **Can it be taken back.** Add it again, with a typed price.

### J4. The code was used by mistake and the customer wants it back

**Where they are.** A placed order with a code.

1. `POST /admin/orders/{id}/coupons/{code}/release` → 200 with the order and `restoredCents`: the code is off, its use is free again, and **the total rises** by what it was worth, with the VAT inside it.

**Result.** Owed grows, and a paid order reads `PARTIALLY_PAID` (#79); the customer may use the code elsewhere.

**If, and else.**

| What is different              | Answer                                                                                                                            | What the person sees | What next                              |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | -------------------- | -------------------------------------- |
| It is a draft                  | 409 `coupon.release_not_a_redemption`                                                                                             | —                    | Remove it in the draft                 |
| Another code than the order's  | 409 `coupon.not_on_order`                                                                                                         | —                    | —                                      |
| Already released, second click | 200, `restoredCents` 0                                                                                                            | —                    | —                                      |
| The order has two codes        | 200, each is released by itself; 409 `coupon.release_share_unknown` when the order is older than the record of what each took off | —                    | Release is not possible for that order |
| Invoiced, closed               | 409 `order_desk.edit_invoiced`, `order_payment.order_closed`                                                                      | —                    | A credit note                          |
| No power                       | 403                                                                                                                               | —                    | —                                      |

**What else changes.** Audit `CouponReleased`, history, the code's budget. A manual discount stays. No mail.

**Order and time.** Under the order's lock; two at once give one use back. **Can it be taken back.** No way to put the code on again.

## Seen as a product

1. **Fixed (F-090, #337):** a line and its piece are written together or not at all, so a piece held in a shopper's basket or sold elsewhere refuses the edit, and of two orders adding one piece one has it. An unpaid order holds the piece as it holds its others (it was sold at once, sold a second time by the payment for a counted unit, and left sold for ever by a cancellation); a paid one buys it. Removing the line gives back what this order holds or sold (`returnOrderPiece`) (src/services/order/order-edit.service.ts).
2. **Fixed (F-114):** an edit computes the order again under its frozen rules, so net + VAT makes the total and an agreed price comes off as agreed.
3. **Fixed (F-115):** these routes refuse a draft.
4. **Fixed (F-113):** the release of a code refuses an invoiced and a closed order, knows every code the order carries, and gives back the VAT inside the discount.
5. **Fixed (F-123):** `address: null` is refused.
6. **Fixed (F-637):** the mail's summary is in the customer's language, and each change is mailed once.
7. **Fixed (#79):** an edit left the payment status as it was: covered and still "partly paid", or owing and still "paid". A refund made as a favour before an edit is not asked back by it.
8. The address edit changes no tax. Decide: refuse another country, or warn.
9. The price of an added line should come from the catalogue, with the discounts power for another one. As it stands the desk's whole discount rule has a side door.
10. **Fixed (#79):** the refusal looked at a number on the order that the issued invoice never writes, so a paid and invoiced order was edited and its invoice kept the old total. It asks for the invoice itself now (`isInvoiced`, `src/services/invoice/invoice.service.ts`).
11. After an invoice there is no way to correct lines. A credit note is the missing piece.

## Operations told here

| Operation                                        | Journey | Scenario document                                                                               |
| ------------------------------------------------ | ------- | ----------------------------------------------------------------------------------------------- |
| `GET /admin/orders/{id}/edit-policy`             | J1      | [scenario](../../endpoints/scenarios/admin-orders/GET_admin_orders_id_edit-policy.md)           |
| `PUT /admin/orders/{id}/address`                 | J1      | [scenario](../../endpoints/scenarios/admin-orders/PUT_admin_orders_id_address.md)               |
| `POST /admin/orders/{id}/lines`                  | J2      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_id_lines.md)                |
| `DELETE /admin/orders/{id}/lines/{lineId}`       | J3      | [scenario](../../endpoints/scenarios/admin-orders/DELETE_admin_orders_id_lines_lineId.md)       |
| `POST /admin/orders/{id}/coupons/{code}/release` | J4      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_id_coupons_code_release.md) |
