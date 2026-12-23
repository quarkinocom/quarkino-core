# Draft lines and prices

What is on the order and what it costs: pieces from the catalogue, lines that are in no catalogue, a price agreed by voice, a discount, and a lock that keeps what was promised. After every change the **whole** draft is computed again; no total is ever patched.

## Who, and what must be true first

- **All of it**: `order_desk.edit` on a live draft of the operator's organisation.
- **A price, a discount**: the capability `order_discounts:manage` as well. The button should be hidden without it.
- Every call carries `If-Match: <version>` from the last answer, and every answer carries the new version. Adding a line, a free line and an agreed price also take an optional `Idempotency-Key`: a repeat with the same key is answered with the first attempt's status and body and does nothing.
- Settings: the two bounds of a free line (by default 500 000 for a unit, 2 000 000 for the line, in minor units).

## The map

```mermaid
flowchart TD
  D["Draft, version n"] --> V{"If-Match is n"}
  V -->|"no"| X["409 order_desk.version_stale"]
  V -->|"yes"| M["The change, not written yet"]
  M -->|"refused"| R["The refusal; still version n"]
  M --> C["All prices, codes, tax and shipping as they would be"]
  C -->|"cannot be computed"| R
  C -->|"computed"| N["Change and money written together, version n+1"]
```

## Journeys

### J1. The customer adds one more piece and drops another

**Where they are.** The open draft, version 4.

1. "Add" with a looked-up piece → `POST /admin/orders/drafts/{id}/lines` `{productEntryId, productUnitId?, quantity}` → 201-shaped draft, version 5. The piece is held until the draft's own expiry. The operator does not choose the price; the catalogue does.
2. "Remove" on another line → `DELETE /admin/orders/drafts/{id}/lines/{lineId}` → 200, version 6. Only **this draft's** hold on that piece is released.
3. The page redraws all totals, not only the line: the courier's fee may have changed, and a code may have fallen away. A code that did is named in `couponsDropped` `[{code, reason}]`, beside the order.

**Result.** The lines, the holds and every amount agree.

**If, and else.**

| What is different                                                                                   | Answer                                                                                          | What the person sees                                       | What next                                           |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------- |
| No `If-Match`                                                                                       | 400 `validation.failed`                                                                         | —                                                          | —                                                   |
| A colleague changed the draft                                                                       | 409 `order_desk.version_stale` `{expected, actual}`                                             | "Changed by someone else"                                  | Read, show the difference, press again              |
| Piece held or sold (a counted unit: fewer free than the quantity)                                   | 409 `order_desk.piece_unavailable` with its reference                                           | "Held by a customer until 18:00" after a look in the holds | [Holds](holds.md)                                   |
| Not sellable (unpublished without `order_desk.unpublished.create` too), size not chosen, module off | 422 `order_desk.piece_not_sellable`, 422 `cart.variant_required`, 503                           | —                                                          | As at opening                                       |
| Last line                                                                                           | 409 `order_desk.lines_required`                                                                 | —                                                          | Add first, or give the draft up                     |
| Line is not there                                                                                   | 404 `order_desk.line_not_found`                                                                 | Somebody removed it                                        | Read                                                |
| Total over the column's ceiling                                                                     | 422 `money.amount_too_large`, nothing written                                                   | —                                                          | Less                                                |
| The draft is an order or is dead                                                                    | 409 `order_desk.not_a_draft`                                                                    | —                                                          | [Editing a placed order](editing-a-placed-order.md) |
| Second click                                                                                        | 409 stale: the first moved the version; with the same `Idempotency-Key`, the first answer again | Not an error to show; read                                 | —                                                   |
| Network lost                                                                                        | —                                                                                               | —                                                          | Read; the version tells whether it worked           |
| Price lock is on                                                                                    | The new line takes today's price and is then locked too                                         | —                                                          | —                                                   |
| The money cannot be computed                                                                        | The refusal, 400 or 422, and nothing is written                                                 | What stands in the way, often the courier                  | Fix what was named                                  |

**What else changes.** Stock availability, unmet-demand report on a release, change history of the order. No mail, no audit row for a catalogue line.

**Order and time.** A shopper and the desk for one piece: one wins. The hold of a line added at hour 71 ends with the draft an hour later. **Can it be taken back.** By the opposite button; the piece may meanwhile be taken.

### J2. The customer wants an engraving that is in no catalogue

**Where they are.** The draft, "Free line".

1. They type a title, an optional description, price, quantity, **kind** (physical, digital, service, or one a module adds), **tax class** and a **reason**. Nothing is preselected, on purpose.
2. `POST /admin/orders/drafts/{id}/free-lines` → the draft, with the line marked as free.

**Result.** A line without a product: no stock, not a basis for any code, taxed under the class the operator chose for ever.

**If, and else.**

| What is different                                | Answer                                                                               | What the person sees | What next                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------------ | -------------------- | -------------------------- |
| Empty title or reason                            | 400; spaces: 422 `order_desk.free_line_title_required`, `order_desk.reason_required` | Field marked         | —                          |
| Unknown tax class                                | 422 `order_desk.tax_class_unknown`                                                   | —                    | Pick from the list         |
| A class that cannot apply to this buyer or place | 422 `order_desk.tax_class_not_applicable`                                            | —                    | Another; check the address |
| Over a bound                                     | 422 `order_desk.free_line_over_bound`                                                | The bound            | A colleague with discounts |
| Over a bound, with `order_discounts:manage`      | 201, and `boundOverriddenBy` written                                                 | —                    | —                          |
| Negative price                                   | 400                                                                                  | —                    | Use the discount, J4       |
| The kind's module is off                         | 503                                                                                  | —                    | —                          |
| Second click                                     | 409 stale; with the same `Idempotency-Key`, the first answer again                   | One line             | Read                       |

**What else changes.** Audit `OrderFreeLineAdd` with who and why. **Order and time.** As J1. **Can it be taken back.** Delete the line; the audit stays. There is no editing of a free line: delete and write again.

### J3. A price is agreed for one line, and everything else is frozen

**Where they are.** A draft with a line at 1 900, while 1 750 was promised.

1. "Agreed price" → `PUT /admin/orders/drafts/{id}/lines/{lineId}/price` `{unitPriceCents: 175000, reason}` → the line shows both the catalogue's and the agreed price, who and when.
2. The other prices must not move before the customer answers: "Lock prices" → `PUT /admin/orders/drafts/{id}/price-lock` `{priceLocked: true}`. Tax, shipping and codes are still computed, on the frozen prices.
3. Later: "back to the catalogue" → the same price call with `null`; the lock off with `false`, and the next answer shows today's prices.

**Result.** The customer's number holds until the draft expires.

**If, and else.**

| What is different                                              | Answer                                                  | What the person sees         | What next       |
| -------------------------------------------------------------- | ------------------------------------------------------- | ---------------------------- | --------------- |
| Without `order_discounts:manage`                               | 403 `order_desk.pricing_not_permitted`                  | —                            | A colleague     |
| No reason, spaces                                              | 400 / 422 `order_desk.reason_required`                  | —                            | —               |
| Below zero                                                     | 400 / 422 `order_desk.override_negative`                | —                            | —               |
| Higher than the catalogue                                      | 200: an agreed price may be more                        | Both prices                  | —               |
| Zero                                                           | 200                                                     | A gift; nothing warns        | —               |
| Line gone                                                      | 404 `order_desk.line_not_found`                         | —                            | —               |
| Ceiling                                                        | 422 `money.amount_too_large`, nothing written           | —                            | —               |
| Lock pressed on a draft whose prices moved since the last read | The prices at the moment of the last **write** are kept | The page may show older ones | Read, then lock |

**What else changes.** Audit `OrderLineOverride`; the operators' alert `commerce.order.discretionary_discount` for those who asked for it, at most once a minute for the same thing. The lock writes who and when on the draft and **no** audit row. Codes work on the agreed price.

**Order and time.** The lock does not stop time: an expired draft dies locked. **Can it be taken back.** Both, at any time before finalising.

### J4. Ten per cent because the customer asked nicely

**Where they are.** The draft's total.

1. "Discount" → `PUT /admin/orders/drafts/{id}/adjustment` `{percent: 10, reason}` → the percentage becomes an amount **now** and only the amount is kept. Codes are taken first, the discount from what is left.
2. "Remove" → `DELETE /admin/orders/drafts/{id}/adjustment` → 200; the reason and the name are cleared from the draft.

**Result.** One discount, with an author.

**If, and else.**

| What is different                | Answer                                                              | What the person sees                     | What next    |
| -------------------------------- | ------------------------------------------------------------------- | ---------------------------------------- | ------------ |
| Both percent and amount          | 422 `order_desk.adjustment_one_of`                                  | —                                        | Send one     |
| Neither                          | 422 `order_desk.adjustment_one_of`                                  | —                                        | Send one     |
| More than the goods              | 200, cut to the goods                                               | Total is shipping only, or zero          | —            |
| A line is added afterwards       | The amount stays                                                    | No longer ten per cent                   | Set it again |
| A line is removed, then put back | Cut to the goods while they are fewer, then the agreed amount again | The agreed discount                      | —            |
| Second discount                  | 200, replaces                                                       | The history and the audit keep the first | —            |
| No permission, no reason, stale  | As J3                                                               | —                                        | —            |
| Delete when there is none        | 200                                                                 | —                                        | —            |

**What else changes.** Audit `OrderAdjustment` with before and after; the same alert. The reason goes into the frozen rules at finalising, so the invoice's history knows it.

**Order and time.** As J1. **Can it be taken back.** Until finalising.

## Seen as a product

1. **Fixed (F-119):** the version moves with the change. A refusal leaves the one the caller holds good.
2. **Fixed (F-120):** a discount is a percentage or an amount, exactly one of them.
3. **Fixed (F-121):** the amount asked for is kept beside the amount taken, and comes back when the goods grow again. A draft from before the change keeps the amount it had.
4. **Fixed (F-122):** the money is computed before anything is written, so a change that cannot be priced leaves no trace.
5. The lock is a promise of money and has no audit row.
6. A free line cannot be edited, and its price is not under the discounts power until it is over the bound. Decide whether a 4 999 free line beside a real piece is an ordinary act.
7. Per-line tax is computed and stored and not returned; the desk cannot read the customer the VAT of one line.
8. A discount of 100 % and a zero price pass with any reason. The alert exists and is opt-in. Decide a threshold that asks for approval ([03-governance](../03-governance/README.md)).

## Operations told here

| Operation                                            | Journey | Scenario document                                                                                   |
| ---------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `POST /admin/orders/drafts/{id}/lines`               | J1      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_drafts_id_lines.md)             |
| `DELETE /admin/orders/drafts/{id}/lines/{lineId}`    | J1      | [scenario](../../endpoints/scenarios/admin-orders/DELETE_admin_orders_drafts_id_lines_lineId.md)    |
| `POST /admin/orders/drafts/{id}/free-lines`          | J2      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_drafts_id_free-lines.md)        |
| `PUT /admin/orders/drafts/{id}/lines/{lineId}/price` | J3      | [scenario](../../endpoints/scenarios/admin-orders/PUT_admin_orders_drafts_id_lines_lineId_price.md) |
| `PUT /admin/orders/drafts/{id}/price-lock`           | J3      | [scenario](../../endpoints/scenarios/admin-orders/PUT_admin_orders_drafts_id_price-lock.md)         |
| `PUT /admin/orders/drafts/{id}/adjustment`           | J4      | [scenario](../../endpoints/scenarios/admin-orders/PUT_admin_orders_drafts_id_adjustment.md)         |
| `DELETE /admin/orders/drafts/{id}/adjustment`        | J4      | [scenario](../../endpoints/scenarios/admin-orders/DELETE_admin_orders_drafts_id_adjustment.md)      |
