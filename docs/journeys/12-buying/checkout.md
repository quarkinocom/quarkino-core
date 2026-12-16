# Checkout

The buyer says where, how and that they agree, and the basket becomes an order with every figure frozen. No money moves here unless store credit covers it all; paying is [the next feature](paying-an-order.md).

## Who, and what must be true first

- **Customer**, or **guest** when `checkout_guest_enabled` is on (off by default).
- The `checkout` switch. A cart with at least one line that can still be bought.
- Settings that change it: `checkout_auto_reserve`, `reserve_ttl_hours`, `consent_doc_version` (frozen onto the order as a string, "1.0" by default), `customer_required_fields` (`first_name`, `last_name`, `company`, `phone`), `require_account` of digital goods, `wallet_usable_at_checkout`, the country header the edge sends.
- For a basket that ships: a delivery method of the shop that takes these goods to this address (10-promotions-tax-shipping).

## The map

```mermaid
flowchart TD
  A["POST /checkout/"] --> B{"May this person check out?"}
  B -->|"guest not taken, plan or file needs an account"| S["Sign in"]
  B --> C{"Ticked, email, fields"}
  C -->|"missing"| F["Error at the field"]
  C --> D{"Goods, delivery, tax place"}
  D -->|"refused"| F2["Choose again"]
  D --> E{"Total as the buyer saw it?"}
  E -->|"no"| R["409, read the basket, agree again"]
  E --> H{"All pieces held by this cart?"}
  H -->|"no"| L["409, piece not named"]
  H --> W{"Store credit asked for"}
  W -->|"none there"| X["409"]
  W --> O["Order, slot, code uses: one transaction"]
  O -->|"credit covers all"| P["Paid at once"]
  O --> Q["Waiting for payment, 48 hours"]
  B -.->|"delivery window or form"| Z["Dead end: the body cannot carry them"]
```

## Journeys

### J1. A customer checks out a piece to be delivered

**Where they are.** The checkout page, signed in. The page has the basket, their addresses ([address book](../02-people/address-book.md)), the delivery options (10-promotions-tax-shipping) and the words of the terms ([terms documents](terms-documents.md)).

1. They pick an address. The page copies it into the body; there is no "address id".
2. They pick a delivery method and see a total. The basket's total has no delivery in it, so the page adds what the quote said.
3. They tick "I agree" → `consentAccepted: true`.
4. `POST /checkout/` with `shippingMethodId`, `address`, `billingCountry` if it differs, `deliveryRequest` (up to 1000), `expectedTotalMinor`, perhaps `useWallet` and `walletId`. Their email is their account's; a sent `email` is ignored.
5. The server, in this order [src/services/checkout/checkout.service.ts]: may they; consent; email; plan lines; retired variants; basket read and pruned; delivery, tax and money composed afresh ([src/services/order/order-composition.ts]); the tax place; the total compared; the pieces held; store credit held; then one transaction: order and lines, number from its series, holds moved from the cart to the order, delivery slot booked, a use of each code claimed, store credit put on the order's clock.
6. 201 with the order, in `pending_payment`, or already `paid` when credit covered all. The page goes to paying with `order.id`.

**Result.** An order with net, tax per rate, delivery, discount, currency, rules, place of taxation and evidence, consent time and version, language, all frozen. The basket is still there. Its pieces are kept for the order until the hold's own end.

**If, and else.**

| What is different                                                                 | Answer                                                                                                                                 | What the person sees                        | What next                                                                                                       |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Guest, and guests are not taken; or the session ran out on this page              | 403 `checkout.signin_required`                                                                                                         | Sign-in                                     | After it the guest cart merges; everything typed must be kept by the page                                       |
| Box not ticked                                                                    | 400 `checkout.terms_required`                                                                                                          | Error at the box                            | Tick                                                                                                            |
| Account with no email (phone sign-in), even if `email` is sent                    | 400 `checkout.email_required`                                                                                                          | "Email needed" on a page where it was typed | **Dead end** here: add an email to the account first ([contact numbers and identities](../01-access/README.md)) |
| A required field is empty                                                         | 422 `validation.failed`, each field `checkout.field_required`                                                                          | Error at the field                          | Fill it. Asked of baskets of files too                                                                          |
| A size was taken off sale since                                                   | 409 `cart.variant_retired` with `title`                                                                                                | The name of it                              | Read the basket, which drops it                                                                                 |
| Everything was dropped, or a second press after a paid order                      | 400 `cart.empty`                                                                                                                       | Empty basket                                | Own orders                                                                                                      |
| The method was switched off                                                       | 422 `shipping.inactive`                                                                                                                | Choose again                                | Reload the quote                                                                                                |
| No method, though something ships                                                 | 400 `checkout.shipping_option_invalid`                                                                                                 | —                                           | Choose                                                                                                          |
| Method not for these goods, this group or this order                              | 422 `shipping.method_not_allowed`                                                                                                      | —                                           | Another                                                                                                         |
| Method not for this address; no address                                           | 400 `checkout.shipping_option_unavailable` / `checkout.shipping_address_required`                                                      | —                                           | Another address or method                                                                                       |
| **The method has delivery windows or a form**                                     | 422 `checkout.delivery_slot_required` and kin; sending `deliverySlotId`, `deliveryDate` or `deliveryFormAnswers` is 400, unknown field | Neither way passes                          | **Dead end**: see Seen as a product, 1                                                                          |
| Only files or services, no address, no `billingCountry`, no country from the edge | 422 field `billingCountry`: `checkout.billing_country_required`                                                                        | Error at the country                        | Send it                                                                                                         |
| The total moved since the page was drawn                                          | 409 `checkout.price_changed` with `expected` and `actual` as bare minor numbers                                                        | "Price changed"; the page formats both      | Show it, ask again. Nothing was held yet                                                                        |
| `expectedTotalMinor` not sent                                                     | 201 at whatever it costs now                                                                                                           | A total they never saw                      | A client must send it                                                                                           |
| A piece is another buyer's, sold, or (no auto hold) not held first                | 409 `checkout.piece_unavailable`, not named                                                                                            | "A piece is unavailable"                    | Read the basket; a piece another holds stays in it silently                                                     |
| **The piece is on their own unpaid order** (back button, then checkout again)     | 409 `checkout.piece_unavailable`                                                                                                       | The same words                              | Pay or cancel the first order ([own orders](own-orders.md)); nothing says so                                    |
| Store credit asked for, none there                                                | 409 `wallet.insufficient_funds`                                                                                                        | —                                           | Untick                                                                                                          |
| Store credit feature off, or not for checkout                                     | `useWallet` ignored; 201                                                                                                               | The full amount is still owed               | The page reads `walletAppliedCents`                                                                             |
| The last use of the code went                                                     | 409 with the code's reason, or `coupon.usage_limit_reached`; nothing made                                                              | Code error on the last page                 | Remove it                                                                                                       |
| The delivery slot filled in between                                               | 409 `checkout.delivery_slot_full`                                                                                                      | —                                           | —                                                                                                               |
| A line kind's module is off                                                       | 503                                                                                                                                    | —                                           | **Dead end** until on                                                                                           |
| Too many tries                                                                    | 429 (20 a minute)                                                                                                                      | Wait                                        | —                                                                                                               |
| Double press, goods                                                               | One 201, one 409 `checkout.piece_unavailable`                                                                                          | An error over a made order                  | List own orders                                                                                                 |
| Double press, only files                                                          | Two 201, two orders                                                                                                                    | —                                           | Pay one; the other dies in 48 hours                                                                             |
| Double press with store credit                                                    | See Seen as a product, 3                                                                                                               | —                                           | —                                                                                                               |
| The answer is lost                                                                | The order may exist                                                                                                                    | A spinner, then an error                    | Own orders. A guest has no list: their order's id is gone with the answer                                       |
| A stale `divisionId`                                                              | Ignored: matched by the text                                                                                                           | —                                           | —                                                                                                               |
| Another currency                                                                  | The order takes the price context's currency; a mixed basket cannot be built                                                           | —                                           | —                                                                                                               |
| Another language                                                                  | Errors in the request's language; the order keeps it for its messages                                                                  | —                                           | —                                                                                                               |

**What else changes.** Holds become the order's; the code's counted uses; a slot's seats; a wallet's free balance; the abandoned-basket reminder is cancelled; the operators' order list shows it. No email yet: `order.confirmation` is sent when it is paid, so a buyer who leaves now has nothing in writing. No audit row.

**Order and time.** The hold keeps the end it was given when the cart took it: 48 hours from _then_. The order's own end is 48 hours after its last change. A piece held a day before checkout is therefore released a day before the order is cancelled, and may be sold to somebody else while the order still says "pay". Delivery and tax are priced after the basket is pruned, so a line that died in between changes the total and is caught by `expectedTotalMinor`.

**Can it be taken back.** Cancel the order ([own orders](own-orders.md)). The basket does not need to be rebuilt; it never left.

### J2. A guest checks out

1. The page asks for an email as well. `POST /checkout/` with `email`.
2. 201. The order keeps a hash of the cart cookie: that cookie is the guest's only key to pay it [src/services/checkout/order-access.ts].

**If, and else.** A membership plan in the basket: 403 `membership.account_required`. A file in the basket: 400 `checkout.digital_requires_account`, unless the type's rule allows guests, and then the file has no way to reach them ([downloads](downloads.md)). An email with a typing mistake: everything goes to a stranger, and no route lets the guest correct it: **dead end**. Cookies cleared before paying: 404 on every pay route; signing in with the same email opens it again, else **dead end** (an operator's payment link). The guest checks out again with the same cookie: a second order, same key.

**Can it be taken back.** Not by the guest: there is no guest cancel. 48 hours do it.

### J3. A customer pays with store credit only

1. `useWallet: true` and enough credit. The server holds the amount, makes the order and settles it in the same request.
2. 201 with the order `paid`. The page shows "thank you" and must not open a payment.

**If, and else.** Credit covers a part: it is all held, the order waits, the card pays the rest. A `walletId` that is not theirs: 404 `wallet.not_found`. In another currency: 422 `wallet.currency_mismatch`. Frozen: 422 `wallet.frozen`. No wallet named and none usable in this currency: the wish is ignored and the order is made at full price [src/services/wallet/wallet.service.ts:486]. These refusals come after the pieces were held, so the pieces stay kept by the basket. The order never paid: credit is free again when it is cancelled.

**What else changes.** The invoice, the mails and the rest of [paid](paying-an-order.md).

### J4. The page asks which ways to pay exist

1. `GET /checkout/payment-methods?currency=EUR` → enabled methods whose provider is there and which take the currency: `id`, `key`, `title`, `displayTitle`, `providerKey`, `isOffline`, `logoAssetId`. Without `currency`, the instance's default.
2. The page lists them.

**If, and else.** None: an empty list; the page still may call "pay", which uses the default provider and not this list. A lower-case currency: not matched against a method that lists its currencies. Instructions are not here; they come when the payment starts. Titles are as the operator typed them, in one language. The online methods in the list cannot be chosen: `POST /checkout/{orderId}/pay` takes no method. Only an offline one's `key` is used. To choose an online one, a signed-in buyer needs the `payments` switch and [paying for a record](../13-money/paying-for-a-record.md).

## Seen as a product

1. **A delivery method with windows or a form cannot be bought.** checked. **Found:** `src/models/checkout/checkout.schemas.ts:112` has no `deliverySlotId`, `deliveryDate`, `deliveryFormAnswers` and refuses unknown fields, while `src/services/checkout/checkout.service.ts:223` reads them; only the desk's body has them.
2. **The hold should live as long as the order.** checked. **Found:** holds are moved with their own end, 48 hours from the hold, and the order ends 48 hours from its last change (`src/services/order/workflow/default-workflow.ts:320`).
3. **Two presses with store credit share one hold.** checked by reading. **Found:** `src/services/checkout/checkout.service.ts:102` keys the hold on the cart, so a second simultaneous checkout gets the first one's hold. If it fails after that, its clean-up (the `catch` that releases `walletHoldId`) gives back the credit the first order counts on, whose settlement is then refused with `wallet.hold_not_active`; if it succeeds (files only), both orders settle on one debit (`src/repositories/wallet/wallet.repository.ts:634`).
4. **An account without an email cannot check out.** checked. **Found:** `src/services/checkout/checkout.service.ts:154`.
5. The consent kept on the order is a setting's string, not the version of any document; changing the terms does not change it. See [terms documents](terms-documents.md).
6. A 409 that names no piece, and is the same for one's own open order.
7. No `Idempotency-Key`: the one step a lost answer hurts most.
8. A buyer gets nothing in writing until the order is paid, and a guest gets no link back to it.
9. `price_changed` carries bare numbers; the currency is not beside them.
10. `expectedTotalMinor` is optional; a client that forgets it charges what it never showed.
11. `customer_required_fields` are read from the address, so a basket of files must send an address to send a phone number.

## Operations told here

| Operation                       | Journey    | Scenario document                                                                                     |
| ------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------- |
| `POST /checkout/`               | J1, J2, J3 | [POST_checkout.md](../../endpoints/scenarios/checkout/POST_checkout.md)                               |
| `GET /checkout/payment-methods` | J4         | [GET_checkout_payment_methods.md](../../endpoints/scenarios/checkout/GET_checkout_payment_methods.md) |
