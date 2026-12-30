# Checkout

The buyer says where, how and that they agree, and the basket becomes an order with every figure frozen. No money moves here unless store credit covers it all, and an order with nothing to pay (a full discount, a free piece) is paid as it is placed: the page reads `paymentStatus`, and offers no payment on `PAID`; paying is [the next feature](paying-an-order.md).

## Who, and what must be true first

- **Customer**, or **guest** when `checkout_guest_enabled` is on (off by default).
- The `checkout` switch. A cart with at least one line that can still be bought.
- Settings that change it: `checkout_auto_reserve`, `reserve_ttl_hours`, `consent_doc_version` (frozen onto the order as a string, "1.0" by default), `checkout_terms_document` (the document the order agrees to; its current version is recorded on the order as `agreedTerms`, F-522), `customer_required_fields` (`first_name`, `last_name`, `company`, `phone`), `require_account` of digital goods, `wallet_usable_at_checkout`, the country header the edge sends.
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
  D -.->|"delivery window, form or service"| Z["sent as deliverySlotId, deliveryDate,<br/>deliveryFormAnswers, shippingMethodKey"]
```

## Journeys

### J1. A customer checks out a piece to be delivered

**Where they are.** The checkout page, signed in. The page has the basket, their addresses ([address book](../02-people/address-book.md)), the delivery options (10-promotions-tax-shipping) and the words of the terms ([terms documents](terms-documents.md)).

1. They pick an address. The page copies it into the body; there is no "address id". The copy includes the map pin (`latitude`, `longitude`) and `secondPhone` where the saved one has them: what the page leaves out, the order and the courier do not have.
2. They pick a delivery method and see a total. The basket's total has no delivery in it, so the page adds what the quote said.
3. They tick "I agree" → `consentAccepted: true`.
4. `POST /checkout/` with `shippingMethodId`, `address`, `billingCountry` if it differs, `deliveryRequest` (up to 1000), `expectedTotalMinor`, perhaps `useWallet` and `walletId`. Their email is their account's; a sent `email` is ignored. An account with no email is reached by its confirmed phone, and nothing more is asked (#68): the order keeps that number (`phone`, E.164) whatever the account's becomes later.
5. The server, in this order [src/services/checkout/checkout.service.ts]: may they; consent; email; plan lines; retired variants; basket read and pruned; delivery, tax and money composed afresh ([src/services/order/order-composition.ts]); the tax place; the total compared; the pieces held; store credit held; then one transaction: order and lines, number from its series, holds moved from the cart to the order, delivery slot booked, a use of each code claimed, store credit put on the order's clock.
6. 201 with the order, in `pending_payment`, or already `paid` when credit covered all. The page goes to paying with `order.id`.

**Result.** An order with net, tax per rate, delivery, discount, currency, rules, place of taxation and evidence, consent time and version, the version of the terms document it was placed under (`agreedTerms`, F-522), language, all frozen. The basket is still there, and loses what was bought when the order is paid. Its pieces are kept for the order until it is paid, cancelled or expires (F-091).

**If, and else.**

| What is different                                                                 | Answer                                                                                                | What the person sees                   | What next                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Guest, and guests are not taken; or the session ran out on this page              | 403 `checkout.signin_required`                                                                        | Sign-in                                | After it the guest cart merges; everything typed must be kept by the page                                                                                                                                                                                                            |
| Box not ticked                                                                    | 400 `checkout.terms_required`                                                                         | Error at the box                       | Tick                                                                                                                                                                                                                                                                                 |
| Account with neither an email nor a **confirmed** phone, no `email` sent          | 422 `checkout.account_email_required`, naming the `email` field                                       | "Enter an email for this order"        | send `email`: it is kept on this order only, the account still has none                                                                                                                                                                                                              |
| A required field is empty                                                         | 422 `validation.failed`, each field `checkout.field_required`                                         | Error at the field                     | Fill it. Asked of baskets of files too                                                                                                                                                                                                                                               |
| A size was taken off sale since                                                   | 409 `cart.variant_retired` with `title`                                                               | The name of it                         | Read the basket, which drops it                                                                                                                                                                                                                                                      |
| Everything was dropped, or a second press after a paid order                      | 400 `cart.empty`                                                                                      | Empty basket                           | Own orders                                                                                                                                                                                                                                                                           |
| The method was switched off                                                       | 422 `shipping.inactive`                                                                               | Choose again                           | Reload the quote                                                                                                                                                                                                                                                                     |
| No method, though something ships                                                 | 400 `checkout.shipping_option_invalid`                                                                | —                                      | Choose                                                                                                                                                                                                                                                                               |
| Method not for these goods, this group or this order                              | 422 `shipping.method_not_allowed`                                                                     | —                                      | Another                                                                                                                                                                                                                                                                              |
| Method not for this address; no address                                           | 400 `checkout.shipping_option_unavailable` / `checkout.shipping_address_required`                     | —                                      | Another address or method                                                                                                                                                                                                                                                            |
| The method has delivery windows or a form, and the choice was not sent            | 422 `checkout.delivery_slot_required` and kin                                                         | Choose a time; answer the questions    | Send `deliverySlotId`, `deliveryDate`, `deliveryFormAnswers` (F-203)                                                                                                                                                                                                                 |
| The carrier offers several services by this method, and none was named            | 422 `checkout.shipping_service_required`                                                              | Choose one                             | Send the offer's `key` as `shippingMethodKey` (F-140)                                                                                                                                                                                                                                |
| Only files or services, no address, no `billingCountry`, no country from the edge | 422 field `billingCountry`: `checkout.billing_country_required`                                       | Error at the country                   | Send it                                                                                                                                                                                                                                                                              |
| The total moved since the page was drawn                                          | 409 `checkout.price_changed` with `expected` and `actual` as bare minor numbers                       | "Price changed"; the page formats both | Show it, ask again. Nothing was held yet                                                                                                                                                                                                                                             |
| `expectedTotalMinor` not sent                                                     | 201 at whatever it costs now                                                                          | A total they never saw                 | A client must send it: the preview's `money.totalMinor`, before store credit, with `useWallet` or without; never its `payableMinor`                                                                                                                                                  |
| A piece is another buyer's, sold, or (no auto hold) not held first                | 409 `checkout.piece_unavailable`, not named                                                           | "A piece is unavailable"               | Read the basket; a piece another holds stays in it silently                                                                                                                                                                                                                          |
| **The piece is on their own unpaid order** (back button, then checkout again)     | 409 `checkout.piece_unavailable`                                                                      | The same words                         | Pay or cancel the first order ([own orders](own-orders.md)); nothing says so                                                                                                                                                                                                         |
| Store credit asked for, none there                                                | 409 `wallet.insufficient_funds`                                                                       | —                                      | Untick                                                                                                                                                                                                                                                                               |
| Store credit feature off, or not for checkout                                     | `useWallet` ignored; 201                                                                              | The full amount is still owed          | The page reads `walletAppliedCents`                                                                                                                                                                                                                                                  |
| The last use of the code went                                                     | 409 with the code's reason, or `coupon.usage_limit_reached`; nothing made                             | Code error on the last page            | Remove it                                                                                                                                                                                                                                                                            |
| The delivery slot filled in between                                               | 409 `checkout.delivery_slot_full`                                                                     | —                                      | —                                                                                                                                                                                                                                                                                    |
| A line kind's module is off                                                       | 503                                                                                                   | —                                      | **Dead end** until on                                                                                                                                                                                                                                                                |
| Too many tries                                                                    | 429 (20 a minute)                                                                                     | Wait                                   | —                                                                                                                                                                                                                                                                                    |
| Double press, goods                                                               | One 201, one 409 `checkout.piece_unavailable`                                                         | An error over a made order             | List own orders                                                                                                                                                                                                                                                                      |
| Double press, only files                                                          | One 201, one 409 `checkout.in_progress`                                                               | An error over a made order             | Open the order in `details.orderId` (`orderNumber` beside it). Absent when a basket checked out before is checked out twice at once: the other request has not placed its order yet; its own 201 has it, or `GET /me/orders/` a moment later. A new try replaces the order just made |
| Double press with store credit                                                    | See Seen as a product, 3                                                                              | —                                      | —                                                                                                                                                                                                                                                                                    |
| The answer is lost                                                                | The order may exist                                                                                   | A spinner, then an error               | Own orders. A guest has no list: their order's id is gone with the answer                                                                                                                                                                                                            |
| A stale `divisionId`                                                              | Ignored: matched by the text                                                                          | —                                      | —                                                                                                                                                                                                                                                                                    |
| No `city`, and a `divisionId` with a city above it                                | 201: the city and province are read from the place                                                    | —                                      | A retired or foreign place never refuses the order; it only fills what is empty                                                                                                                                                                                                      |
| No `city`, and a place that names none                                            | 400 `checkout.shipping_address_required`                                                              | The address form                       | Type the city                                                                                                                                                                                                                                                                        |
| Half a map pin, or a `secondPhone` that is no complete number                     | 422 `address.location_incomplete` by the missing half; 422 `contact.phone_malformed` by `secondPhone` | The address form                       | A landline is accepted                                                                                                                                                                                                                                                               |
| An address typed with no `divisionId`, when the shop requires a place             | 422 `geo.division_required` by `divisionId`, before any pricing                                       | The address form                       | Only where the country's tree reaches `address_division_depth`; a country whose tree stops above it passes                                                                                                                                                                           |
| Another currency                                                                  | The order takes the price context's currency; a mixed basket cannot be built                          | —                                      | —                                                                                                                                                                                                                                                                                    |
| Another language                                                                  | Errors in the request's language; the order keeps it for its messages                                 | —                                      | —                                                                                                                                                                                                                                                                                    |

**What else changes.** Holds become the order's; the code's counted uses; a slot's seats; a wallet's free balance; the abandoned-basket reminder is cancelled; the operators' order list shows it. When `checkout_terms_document` names a document with a published version, the order records it and, for a signed-in buyer acting for themselves, an acceptance of that version is written in the same transaction (as `POST /me/documents/{key}/accept` would; not when an operator acts as the buyer). No email yet: `order.confirmation` is sent when it is paid, so a buyer who leaves now has nothing in writing. No audit row.

**Order and time.** Once the order takes a hold, the hold has no clock of its own: the release job skips holds that carry an order, and the hold ends when the order is paid (sold), cancelled or expires, 48 hours after its last change (F-091). Delivery and tax are priced after the basket is pruned, so a line that died in between changes the total and is caught by `expectedTotalMinor`. Several checkouts of one basket at the same moment (two tabs, a retry, a double press) make one order: one answers 201 and every other 409 `checkout.piece_unavailable`, because the basket's holds move to the first order inside its transaction and the rest find none left to claim. A loser no longer answers 500 when the order transactions hold the whole connection pool: the order number's prefix is read before the transaction opens (#126). A press repeated after a lost answer, with the same `Idempotency-Key` (a UUID the page makes per press of "Place order") and the same body, is answered `201` with the first order and `Idempotent-Replayed: true`, and nothing is placed; with another body, 422 `idempotency.key_reused`; while the first still runs, it waits up to two seconds for it, then 409 `idempotency.in_progress`. The same key on another storefront is refused, never answered with this shop's order. A checkout of a basket this buyer already checked out, whose order is still unpaid, first cancels that order as `superseded` (as the system, no email; it gives back its pieces, seat, store-credit hold and code uses) and places the new one, after the refusals that need nothing it holds and before the basket is priced. Not while money for it may still arrive (a gateway attempt, a receipt, a deposit): 409 `checkout.payment_in_flight` with its `orderId`, and the page offers to pay or withdraw that payment. The second of two such checkouts at once: 409 `checkout.in_progress`.

**Can it be taken back.** Cancel the order ([own orders](own-orders.md)). The basket does not need to be rebuilt; it never left.

### J2. A guest checks out

1. The page asks for what the public setting `checkout_guest_contact` says (#68): `email` (the default), `phone`, or `either`. `POST /checkout/` with `email`, `phone`, or both. A phone is completed with the shop's calling code (`auth_default_calling_code`) and kept in E.164; under `email` a sent phone is not kept.
2. 201. The order keeps a hash of the cart cookie: that cookie is the guest's only key to pay it [src/services/checkout/order-access.ts].

**If, and else.** A membership plan in the basket: 403 `membership.account_required`. A file in the basket: 400 `checkout.digital_requires_account`, unless the type's rule allows guests, and then the file has no way to reach them ([downloads](downloads.md)). Under `phone`, no phone: 422 `checkout.phone_required`, naming `phone`. Under `either`, neither: 422 `checkout.contact_required`, naming both. A number that cannot be completed: 422 `contact.phone_malformed`. A guest who gives only a phone and buys a file: 422 `checkout.email_required_for_download`, before any money, since a file's link goes by email alone. A phone is written to only where the operators routed the order's notices to a text ([notices](../14-messaging/README.md)); where they did not, this guest hears nothing and looks the order up by number and phone. An email with a typing mistake: everything goes to a stranger, and no route lets the guest correct it: **dead end**. Cookies cleared before paying: 404 on every pay route; signing in with the same email opens it again, else **dead end** (an operator's payment link). The guest checks out again with the same cookie: the first order, unpaid, is superseded by the second, unless the page sent the same `Idempotency-Key`, which answers the first order again. A guest who signs in between the two presses is someone else to the key, and the second press runs.

**Can it be taken back.** Not by the guest: there is no guest cancel. 48 hours do it.

### J3. A customer pays with store credit only

1. `useWallet: true` and enough credit. The server holds the amount, makes the order and settles it in the same request.
2. 201 with the order `paid`. The page shows "thank you" and must not open a payment.

**If, and else.** Credit covers a part: it is all held, the order waits, the card pays the rest. A `walletId` that is not theirs: 404 `wallet.not_found`. In another currency: 422 `wallet.currency_mismatch`. Frozen: 422 `wallet.frozen`. No wallet named and none usable in this currency: the wish is ignored and the order is made at full price [src/services/wallet/wallet.service.ts:486]. These refusals come after the pieces were held, so the pieces stay kept by the basket. The order never paid: credit is free again when it is cancelled. A press repeated while the first still runs is handed the hold the first placed, so the credit is set aside once. **Fixed:** a customer paid this way eight times at most, and the ninth purchase and each one after it was 409 `wallet.hold_not_active` for good, abandoned checkouts counted too; there is no limit now [src/services/checkout/checkout.service.ts, `cartHoldKey`].

**What else changes.** The invoice, the mails and the rest of [paid](paying-an-order.md).

### J4. The page asks which ways to pay exist

1. `GET /checkout/payment-methods?currency=EUR` → enabled methods whose provider is there and which take the currency: `id`, `key`, `title`, `displayTitle`, `providerKey`, `isOffline`, `logoAssetId`. Without `currency`, the instance's default.
2. The page lists them.

**If, and else.** None: an empty list; the page still may call "pay", which uses the default provider and not this list. A method whose provider declares a required credential or setting the method does not hold is not listed [src/services/payments/method-credentials.ts]. A lower-case currency: not matched against a method that lists its currencies. Instructions are not here; they come when the payment starts. Titles are as the operator typed them, in one language. The online methods in the list cannot be chosen: `POST /checkout/{orderId}/pay` takes no method. Only an offline one's `key` is used. To choose an online one, a signed-in buyer needs the `payments` switch and [paying for a record](../13-money/paying-for-a-record.md).

### J5. The last step shows the order's money before it is placed

**Where they are.** The review step, with a method, an address and perhaps store credit chosen.

1. The page sends what it will send to place the order, without `consentAccepted` →
   `POST /checkout/preview` → 200 `{currencyCode, money{subtotalMinor, giftPackagingMinor, discountMinor, shippingMinor,
taxMinor, totalMinor}, wallet, payableMinor, expectedTotalMinor}`, `private, no-store`. A wrapping
   chosen in the basket is a line of the order: inside `subtotalMinor`, and said apart in
   `giftPackagingMinor`; the order holds it as a line with `origin: "gift_packaging"`, at 0 for a
   free wrapping, so the order always says which one was chosen.
2. The server prices it as `POST /checkout/` does, through the same steps and the same composition:
   the lines at today's prices, the codes, the delivery to that address, the tax of that place, the
   billing country's refusal. With `useWallet`, `wallet{appliedMinor, shortfallMinor}` is what the
   balance would cover and what is left to pay; `payableMinor` is that rest
   [src/services/checkout/checkout.service.ts, `previewCheckout`].
3. The page shows the figures and, when the buyer confirms, sends `POST /checkout/` with
   `expectedTotalMinor` from the preview: a total that moved in between is refused 409
   `checkout.price_changed`, and nothing is charged that was not shown.

**Result.** No order, no hold, no wallet hold, no audit: an earlier unpaid order of the basket is not
superseded. The basket is read as `GET /cart/` reads it, so a line sold since is pruned and a code
that no longer applies is dropped, as that read does; a signed-in buyer's wallet is opened by the
read if they had none.

**If, and else.** Each refusal is the order's: 400 for a body the order would refuse (a missing
method or address; `consentAccepted` is not part of this body), 403 for a guest where the shop takes
none, 404 with the `checkout` switch off, 409 for a held piece or an empty basket, 422 for a missing
required field, a wallet refusal or a billing country the shop does not sell to. The general ceiling
is 20 a minute.

**Can it be taken back.** Nothing to take back.

## Seen as a product

1. **Fixed (F-203, F-140):** a delivery method with windows, a form or several services can be bought: the body takes `deliverySlotId`, `deliveryDate`, `deliveryFormAnswers` and `shippingMethodKey`.
2. **Fixed (F-091):** a hold under an order ends with the order, not on its own clock: `releaseExpiredReservations` skips holds that have an `orderId`, and a draft's expiry or the unpaid order's cancellation releases them (`src/repositories/cart/reservation.repository.ts`).
3. **Fixed (F-131):** of two presses with store credit, the one that fails leaves the credit the other's order counts on.
4. **Fixed (F-205):** an account without an email checks out with its confirmed phone (#68), or with the `email` it sends, kept on the order only and never written to the account; with neither, 422 `checkout.account_email_required`. An account that has an email keeps it: a body `email` beside it is ignored
   [src/services/checkout/checkout.service.ts:169]. Checked.
5. **Fixed (F-522):** the order records the current published version of the document
   `checkout_terms_document` names, as `agreedTerms`; the setting's string `consent_doc_version` is
   still frozen beside it. See [terms documents](terms-documents.md).
6. A 409 that names no piece, and is the same for one's own open order.
7. **Fixed:** `POST /checkout/` takes `Idempotency-Key`. A repeat after a lost answer, with the same key and body, is answered with the order the first press placed and places none; a guest's record is named by a hash of the cart token. A client that sends no key is answered as before: a second press without one supersedes the first order (item 8), and does not answer it again ([the repeat](#j1-a-customer-checks-out-a-piece-to-be-delivered)).
8. **Fixed:** a buyer who changes the basket's delivery or address and checks out again was refused on their own piece; the unpaid order is now superseded by the new checkout. **Fixed (#277):** a guest who signed in in between is reached too: the sign-in's merge gives the account the guest's unpaid order of that basket, proved by its token, and the account's checkout supersedes it.
9. A buyer gets nothing in writing until the order is paid, and a guest gets no link back to it.
10. `price_changed` carries bare numbers; the currency is not beside them.
11. `expectedTotalMinor` is optional; a client that forgets it charges what it never showed. The
    preview (J5) answers the figure to send.
12. `customer_required_fields` are read from the address, so a basket of files must send an address to send a phone number.

## Operations told here

| Operation                       | Journey    | Scenario document                                                                                     |
| ------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------- |
| `POST /checkout/`               | J1, J2, J3 | [POST_checkout.md](../../endpoints/scenarios/checkout/POST_checkout.md)                               |
| `GET /checkout/payment-methods` | J4         | [GET_checkout_payment_methods.md](../../endpoints/scenarios/checkout/GET_checkout_payment_methods.md) |
| `POST /checkout/preview`        | J5         | [POST_checkout_preview.md](../../endpoints/scenarios/checkout/POST_checkout_preview.md)               |
