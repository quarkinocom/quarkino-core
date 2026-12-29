# Draft delivery and finalising

Where it goes, by whom and when; which codes; where the sale came from; whether the customer is to be written to; and then the one press that turns a private draft into an order with a number. The customer agreed on the phone, so the operator records **how** and **to what** they agreed.

## Who, and what must be true first

- **Address, shipping, codes, provenance**: `order_desk.edit`. **Silence**: `order_desk.edit` and the power to process. **Finalise**: `order_desk.process`. A desk author can do all but the last two.
- `If-Match` on every call, as in [lines and prices](draft-lines-and-prices.md).
- Shipping methods exist and allow this country and these lines. A method with slots has a calendar. The `coupons` switch for codes.
- Setting: how far back a sale may be dated (30 days; 0 switches the bound off).

## The map

```mermaid
flowchart TD
  A["Address"] --> S["Shipping method, slot, answers"]
  S -->|"refused"| A
  S --> C["Codes"]
  C --> P["Where it came from, when"]
  P --> Q{"Finalise"}
  Q -->|"line unavailable"| L["Lines"]
  Q -->|"no consent"| Q2["409 order_desk.consent_required"]
  Q -->|"a code no longer applies"| C
  Q -->|"slot full"| S
  Q -->|"code used up"| C
  Q -->|"the move is refused"| Z["Still a draft, nothing written"]
  Q -->|"all good"| N["Number, rules frozen, slot booked, code claimed"]
  N --> M["Workflow move"]
  M --> O["pending_payment"]
```

## Journeys

### J1. The operator writes down where it goes and who brings it

**Where they are.** The draft, with an address picked from the customer's book or typed.

1. `PUT /admin/orders/drafts/{id}/address` `{address}` → 200. Tax is worked out again for that country. Street, city, postal code and country are needed; an optional `divisionId` is stored with it, so a shipping zone made of divisions matches. So are a map pin (`latitude` and `longitude`, both or neither: half is 422 `address.location_incomplete`) and a `secondPhone`, a landline allowed; the customer's saved addresses in the lookup carry them.
2. The picker → `GET /admin/orders/drafts/{id}/shipping-options` → `{needsShipping, addressMissing, offers, pickup, unavailableReason}`: the methods the next step accepts for this draft, each at the fee it would charge (0 with a free-shipping code). It asks the order's own composition with the draft's lines, customer, codes and address, and writes nothing. Without a whole address only the methods that need none are listed; `needsShipping: false` is a draft with nothing to send; `unavailableReason: "shipping.inactive"` is a shop that has shipping switched off.
3. `PUT /admin/orders/drafts/{id}/shipping` `{shippingMethodId, shippingMethodKey?, deliverySlotId?, deliveryDate?, deliveryFormAnswers?}` → 200; `shippingMethodKey` names which of the method's offers. The choice is **composed before it is stored**: a method that cannot be offered leaves the draft as it was.
4. The page shows the fee and, if there is one, the chosen hour. The hour is **not** booked yet.

**Result.** Fee, tax, totals. The slot's seat is still everybody's.

**If, and else.**

| What is different                              | Answer                                                                                                                 | What the person sees | What next                                                                   |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------- | --------------------------------------------------------------------------- |
| Half an address                                | 400                                                                                                                    | Fields marked        | —                                                                           |
| `address: null`                                | 200, cleared; with a chosen method that needs an address, 400 `checkout.shipping_address_required` and nothing written | —                    | Choose another method or none first                                         |
| Method is off                                  | 422 `shipping.inactive`                                                                                                | —                    | Another                                                                     |
| Method may not carry these goods               | 422 `shipping.method_not_allowed`                                                                                      | —                    | Another                                                                     |
| Unknown method                                 | 400 `checkout.shipping_option_invalid`                                                                                 | —                    | —                                                                           |
| No address yet                                 | 400 `checkout.shipping_address_required`                                                                               | —                    | Address first                                                               |
| Not offered there                              | 400 `checkout.shipping_option_unavailable`                                                                             | —                    | Another                                                                     |
| Slots wanted, none given                       | 422 `checkout.delivery_slot_required`                                                                                  | Slot and date marked | Choose                                                                      |
| Slot of another method, switched off           | 400 `checkout.delivery_slot_invalid`                                                                                   | —                    | —                                                                           |
| Date not bookable                              | 400 `checkout.delivery_date_unavailable`                                                                               | —                    | Another                                                                     |
| The method has no calendar                     | 400 `checkout.delivery_window_missing`                                                                                 | —                    | **Dead end** for the operator: the owner                                    |
| The method's form was deleted                  | 400 `checkout.delivery_form_missing`                                                                                   | —                    | The owner                                                                   |
| The method has a form with a required question | 422 `checkout.delivery_fields_invalid` per question, nothing written                                                   | The questions marked | Send the choice again with `deliveryFormAnswers`; they stay with the method |
| `shippingMethodId: null`                       | 200                                                                                                                    | No method            | Allowed until finalising                                                    |
| Stale, not a draft, expired session            | 409, 409, 401                                                                                                          | —                    | As before                                                                   |

**What else changes.** Amounts; history. No audit row, no mail.

**Order and time.** The fee and the seat may be gone at finalising. **Can it be taken back.** Send another or null.

### J2. The customer reads out a code

**Where they are.** The draft, the code field.

1. `POST /admin/orders/drafts/{id}/coupons` `{code}` → 200 with the new discount. The same gates as in a cart: who, what, where to, how many codes.
2. "Remove" → `DELETE /admin/orders/drafts/{id}/coupons/{code}` → 200.

**Result.** The code hangs on the draft. Its use is **not** spent: two drafts may carry the last use.

**If, and else.**

| What is different                   | Answer                                                                                  | What the person sees       | What next                            |
| ----------------------------------- | --------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------ |
| Codes are switched off              | 422 `coupon.codes_disabled`                                                             | —                          | —                                    |
| Unknown, expired                    | 422 `coupon.code_invalid`                                                               | —                          | —                                    |
| Already on                          | 422 `coupon.already_applied`                                                            | —                          | —                                    |
| Too many                            | 422 `coupon.max_per_cart`                                                               | —                          | Remove one                           |
| Not for these goods or this country | 422 `coupon.not_eligible_cart`                                                          | —                          | Address first, it may be the country |
| It stops applying later             | 200 on the next answer, without the code, and `couponsDropped` names it with the reason | The total went up, and why | Tell the customer                    |
| The `coupons` switch goes off       | Every code falls off at the next answer, each named in `couponsDropped`                 | The same                   | Type again later                     |
| Code not on the draft               | 404 `coupon.not_found`                                                                  | —                          | —                                    |
| A code that gives free shipping     | 200, and the fee is 0                                                                   | No delivery cost           | —                                    |

**What else changes.** Amounts. **Order and time.** Claimed at finalising, the last of the locks. **Can it be taken back.** Yes.

### J3. The sale was made on Saturday, by a referral, and the customer wants no mail

**Where they are.** The draft's "More".

1. `PUT /admin/orders/drafts/{id}/provenance` `{effectiveAt, referrerUserId, locale}` → 200. Sent fields are set; the language decides the mails.
2. `PUT /admin/orders/drafts/{id}/suppression` `{suppressed: true, reason}` → 200. From here the customer gets no mail about this order, edits included. Staff alerts go on.

**Result.** Both are on the order for ever. Silence **cannot be lifted after finalising**.

**If, and else.**

| What is different                       | Answer                                                                                 | What the person sees | What next   |
| --------------------------------------- | -------------------------------------------------------------------------------------- | -------------------- | ----------- |
| Date unreadable / future / too far back | 422 `order_desk.effective_at_invalid` / `effective_at_future` / `effective_at_too_old` | The bound in days    | —           |
| Referrer is nobody                      | 422 `order_desk.referrer_unknown`                                                      | —                    | —           |
| Silence without the power               | 403 `order_desk.suppression_not_permitted`                                             | —                    | A colleague |
| Silence without a reason                | 422 `order_desk.reason_required`                                                       | —                    | —           |
| Lifting it                              | 200, no reason needed                                                                  | —                    | —           |

**What else changes.** Audit `OrderBackdated` when a date was sent; audit for the silence. **Order and time.** As above. **Can it be taken back.** Until finalising.

### J4. "Yes, I take it": the draft becomes an order

**Where they are.** A complete draft. The customer said yes on the phone.

1. The page asks: how did they agree (channel) and to which version of the terms. Both are free text.
2. `POST /admin/orders/drafts/{id}/finalise` with `If-Match` and `{consent: {channel, docVersion}}`.
3. The system asks again: lines, availability, codes, shipping (now required), tax, and whether the workflow would make the move for this operator (the move exists, the operator may make it, every guard passes). Then, in one transaction: amounts, the frozen rules, the consent "recorded by an operator", who recorded it, the author (the operator who opened the draft; the finaliser only for a draft opened before authors were recorded), **the real number**, no expiry any more, the seat in the slot, the use of each code.
4. Then, as a second step, the workflow move → 200 with the order in `pending_payment`.
5. The operator goes on to [taking the money](taking-the-money.md). **No mail is sent at this moment**; the confirmation comes with the payment.

**Result.** An order like one from the checkout, 48 hours to pay. One with nothing to pay (a full discount, a free piece) is paid at once: 200 with `paymentStatus: PAID`, the piece sold, the invoice issued, no payment written.

**If, and else.**

| What is different                                       | Answer                                                                                                                                                         | What the person sees                                                        | What next                                                                                                            |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| No consent                                              | 400, or 409 `order_desk.consent_required` for spaces                                                                                                           | —                                                                           | —                                                                                                                    |
| A flagged line, or one sold since                       | 409 `order_desk.line_unavailable` with its reference                                                                                                           | —                                                                           | Remove it                                                                                                            |
| **The piece is held by somebody else**                  | 409 `order_desk.piece_taken` `{reference}`, nothing written                                                                                                    | Which piece                                                                 | Take the line off, or ask the holder. A piece whose hold was let go and is free is held again, and the answer is 200 |
| The draft's time is over, the sweep has not come        | 409 `order_desk.draft_expired`                                                                                                                                 | "Start a new one"                                                           | A new draft                                                                                                          |
| No courier for goods that need one                      | The shipping refusals of J1                                                                                                                                    | —                                                                           | J1                                                                                                                   |
| Slot filled meanwhile                                   | 409 `checkout.delivery_slot_full`, nothing written                                                                                                             | Still a draft                                                               | Another hour                                                                                                         |
| Slot removed                                            | 409 `checkout.delivery_slot_invalid`                                                                                                                           | —                                                                           | —                                                                                                                    |
| A code stopped applying since the draft was last read   | 409 `order_desk.coupon_lost` `{code}`, nothing written                                                                                                         | The total would have gone up                                                | Read the draft, tell the customer the new price, finalise                                                            |
| The code's last use went                                | 409 `coupon.usage_limit_reached`, nothing written                                                                                                              | —                                                                           | Remove the code, tell the customer the new price                                                                     |
| Stale                                                   | 409 `order_desk.version_stale`                                                                                                                                 | —                                                                           | Read                                                                                                                 |
| The workflow has no such move, or not for this operator | 409 `order.invalid_status_transition`, 403 `order.transition_not_manual` or `order.transition_capability_required`, 422 with a guard's reason; nothing written | Still a draft, no number                                                    | The owner fixes the workflow or a colleague with the right finalises                                                 |
| Total is zero                                           | 200, `pending_payment` with nothing to pay                                                                                                                     | A recorded payment is 409 `checkout.order_not_payable`; none can be started | **Dead end** (_unverified_ whether another path settles it)                                                          |
| Second click, after                                     | 409 `order_desk.not_a_draft`                                                                                                                                   | It worked                                                                   | Open the order                                                                                                       |
| Two presses at the same moment                          | One 200; the other 409                                                                                                                                         | —                                                                           | —                                                                                                                    |
| Network lost                                            | —                                                                                                                                                              | —                                                                           | Read; the number tells                                                                                               |

**What else changes.** Audit `OrderDraftFinalise`, order event, `commerce.order.stateChanged`, reports, seat of the slot, budget of the code. The customer, if they have an account, now sees the order among their own. Money: nothing.

**Order and time.** The holds now end with the order, not on their own date: the sweep of expired holds leaves a hold under an order alone, and it ends at the sale, or at the cancellation when nobody pays. Extending such a hold answers 409 `order_desk.hold_ends_with_order` ([holds](holds.md)). A move the workflow refuses is asked before anything is written; a guard that changes its mind between that question and the move is the only gap left.

**Can it be taken back.** An order cannot be turned into a draft. An operator cancels it with a reason ([working an order](working-an-order.md)), or it ends when nobody pays.

## Seen as a product

1. **Fixed (F-090, #337):** at payment `effect.mark_pieces_sold` sells only what this order holds or what is on the shelf (`sellPieceToOrder`); a piece another buyer holds stays with them, the order is paid all the same and carries an order event `stock_unavailable_at_sale` naming the pieces (src/services/order/workflow/effects.ts). Finalising asks, in the transaction that writes the order, whether the draft still holds every piece and the line's whole quantity (`ensureOrderHolds`): what it lost is held again where it is free and refused where it is not, and a draft past its time is refused (src/services/order/order-desk.service.ts).
2. **Fixed (F-091):** a hold under an order has no date of its own: `releaseExpiredReservations` sweeps only holds with no order, and an order's holds end at its sale, its cancellation or the draft's expiry (src/repositories/cart/reservation.repository.ts:621-626). Extending a finalised order's hold is 409 `order_desk.hold_ends_with_order`.
3. **Fixed (F-118):** `PATCH …/status` answers 409 `order_desk.finalise_required` for a draft, whatever state is asked for, except giving it up (`assertNotFinalisedByHand`, src/services/order/order-admin.service.ts). That door still cancels a draft without a version.
4. **Fixed (F-204):** the answers to the courier's questions are kept on the draft and used at every pass.
5. **Fixed (F-136):** `planDraft` and `finaliseDraftOrder` pass the code's `freeShipping` to `composeOrder`, which zeroes the shipping fee (src/services/order/order-desk.service.ts:776, 1415; src/services/order/order-composition.ts:455).
6. **Fixed (F-511):** `finaliseDraftOrder` asks `assertTransitionAllowed` (the move exists, the operator may make it, every guard passes) before the transaction that writes the number, the slot and the codes, so a refused move leaves none of them (src/services/order/order-desk.service.ts; src/services/order/workflow/transition.service.ts). A guard that changes its mind between the question and the move is the residue.
7. **Fixed (F-116):** a finalised line carries the price it was composed with.
8. **Fixed (F-117):** a code the desk takes off is named with its reason, and finalising stops instead of going on at a higher total.
9. The consent's version is free text and is not compared with any published terms. A list of the terms in force, and a channel list, would make it evidence.
10. Nobody writes to the customer at finalising. If they are to pay by link, the operator's copy and paste is the only message. Decide: an "order made for you" mail with the link in it.
11. The draft read does not give the chosen method, slot, date or list of codes; after a reload the form cannot show what was chosen.
12. The address body takes an optional `divisionId`, stored with it, so a shipping zone made of divisions matches at the desk as at the checkout (F-499, src/models/order/order.schemas.ts). An address sent without one resolves to no division, as a saved address with a stale id does at the checkout.

## Operations told here

| Operation                                         | Journey | Scenario document                                                                                 |
| ------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------- |
| `PUT /admin/orders/drafts/{id}/address`           | J1      | [scenario](../../endpoints/scenarios/admin-orders/PUT_admin_orders_drafts_id_address.md)          |
| `GET /admin/orders/drafts/{id}/shipping-options`  | J1      | [scenario](../../endpoints/scenarios/admin-orders/GET_admin_orders_drafts_id_shipping_options.md) |
| `PUT /admin/orders/drafts/{id}/shipping`          | J1      | [scenario](../../endpoints/scenarios/admin-orders/PUT_admin_orders_drafts_id_shipping.md)         |
| `POST /admin/orders/drafts/{id}/coupons`          | J2      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_drafts_id_coupons.md)         |
| `DELETE /admin/orders/drafts/{id}/coupons/{code}` | J2      | [scenario](../../endpoints/scenarios/admin-orders/DELETE_admin_orders_drafts_id_coupons_code.md)  |
| `PUT /admin/orders/drafts/{id}/provenance`        | J3      | [scenario](../../endpoints/scenarios/admin-orders/PUT_admin_orders_drafts_id_provenance.md)       |
| `PUT /admin/orders/drafts/{id}/suppression`       | J3      | [scenario](../../endpoints/scenarios/admin-orders/PUT_admin_orders_drafts_id_suppression.md)      |
| `POST /admin/orders/drafts/{id}/finalise`         | J4      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_drafts_id_finalise.md)        |
