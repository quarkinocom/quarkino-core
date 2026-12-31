# The cart

A person gathers pieces they may buy, sees what they cost now, and may keep them off the shelf for a while. It works before there is an account, so that deciding to buy does not start with a form.

## Who, and what must be true first

- **Visitor or customer.** Every route reads the session if there is one and works without it.
- The `cart` switch is on.
- A visitor's cart is named by the `cart_token` cookie (HttpOnly, 30 days; on a second storefront `cart_token-<key>`). A customer's cart is one per organisation; the storefront key of the request chooses the organisation [src/services/cart/cart-session.ts].
- Sale rules of the product type: `reserve_enabled`, `reserve_ttl_hours` (48), `reserve_expiry_notice_hours` (6; 0 is off), `inventory_transitions_enabled` [src/services/cart/reservation.sale-panel.ts].
- Pricing on, a price for the piece in the buyer's currency and customer group.
- For a delivery quote: delivery methods, zones and rates of the shop
  ([shipping methods and offers](../10-promotions-tax-shipping/shipping-methods-and-offers.md)).

Every answer is the whole basket, `private, no-store`.

## The map

```mermaid
flowchart TD
  A["First touch, even a read"] --> B["Cart made, cookie set"]
  B --> C{"Add a piece"}
  C -->|"on sale, has a price, not already in"| D["Line, quantity 1, or more of a counted unit"]
  D -->|"PATCH the line's key"| D
  C -->|"refused"| C
  D --> E["Read: prices followed, dead lines dropped"]
  E -->|"sold, retired, out of season"| F["removed"]
  E -->|"price moved"| G["repriced, told once"]
  D --> H{"Hold all pieces"}
  H -->|"all free or ours"| I["Held until the end of the time"]
  H -->|"any one taken"| J["Nothing held, piece not named"]
  I -->|"time is up"| E
  D -->|"line removed"| K["Line gone, its hold given back"]
  B -->|"sign in"| L["Guest cart merged into the account's"]
  E --> M["Checkout"]
  E -->|"destination"| Q["Delivery quote for this basket"]
  Q --> M
```

## Journeys

### J1. A visitor puts a piece in the basket and looks at it

**Where they are.** A product page ([browsing the shop](../09-catalogue/browsing-the-shop.md)), not signed in, no cookie.

1. The header asks `GET /cart/` to show a number. That read makes a cart and a cookie. 200 with no lines.
2. They choose a size. The page knows the variant's `id`.
3. "Add to basket" → `POST /cart/lines` with `productId` and, for a product sold by variant, `productUnitId` → 201 with the basket. `quantity` is one when left out; more than one is for counted goods (J7). Each line answers its `lineKey`, its `quantity` and `lineTotalMinor`.
4. The basket page reads `GET /cart/` again: lines with title, `image` (the picture the product's card shows, as `{url, alt, width, height, variants}` with an address for each size, null where it has none), `path` (the product's address), `maxPerOrder` (the most one order may take of it, null for no cap: stop the stepper there), the size in the reader's words (`variant.options`: `label` and `valueLabel`), price, the total, tax as the shop's own place would charge it (no address is known yet; the tax block is null when nothing is charged), `requiresShipping`, codes, and three lists of what the server changed by itself: `removed`, `repriced`, `couponsDropped`.
5. They take one out → `DELETE /cart/lines/{productId}`; with `?productUnitId=` only that size, without it every line of the product. 200 with the basket.

**Result.** A line with the price it was added at. Nothing is kept off the shelf: another buyer can still take the piece.

**If, and else.**

| What is different                                                                 | Answer                                                           | What the person sees                          | What next                                                                                      |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Unpublished, or not in this storefront                                            | 404 `cart.product_not_found`                                     | "Not found"                                   | Back to the shop                                                                               |
| Sold by variant, none named                                                       | 422 `cart.variant_required` (field `productUnitId`)              | Error at the size picker                      | Choose one                                                                                     |
| The variant is not on sale, or is another product's                               | 404 `cart.product_not_found`                                     | "Not found" for a product they are looking at | Reload the page                                                                                |
| A physical piece not `in_stock`: reserved or sold                                 | 409 `cart.piece_no_longer_available`                             | "No longer available"                         | The [waitlist](../09-catalogue/back-in-stock-waitlist.md). It also means "you hold it": see J3 |
| Before or after the sale window, the chosen variant's own where it has one (#266) | 409 `cart.sale_not_started` / `cart.sale_ended` with the date    | The date                                      | Come back                                                                                      |
| Pricing is off                                                                    | 422 `cart.pricing_disabled`                                      | Error                                         | **Dead end** for a buyer                                                                       |
| No price for this buyer                                                           | 409 `cart.piece_unavailable_now`                                 | "Unavailable now"                             | **Dead end**: nothing says it is the price that is missing                                     |
| Another currency than the pieces already in                                       | 422 `cart.currency_mismatch` with the currencies                 | Both codes                                    | Empty the basket or leave this piece                                                           |
| The sum no longer fits a whole number column                                      | 422 of the money guard (field `productEntryId`)                  | Error                                         | Fewer pieces                                                                                   |
| A module refuses the line                                                         | 422 with the module's own key                                    | The module's words                            | As it says                                                                                     |
| The module of this kind of line is off                                            | 503                                                              | "Try later"                                   | **Dead end** until it is on; an existing line of that kind is dropped as `removed`             |
| Already in the basket; second click; the first answer was lost                    | 409 `cart.piece_already_in_cart`, with `details.lineKey`         | An error for something that worked            | Treat it as success; for counted goods, `PATCH /cart/lines/{lineKey}` with the wanted number   |
| More than one of a single piece, or more than is free                             | 409 `cart.quantity_unavailable`, no number                       | "That many can't be added"                    | Fewer (J7)                                                                                     |
| Removing a line that is not there                                                 | 200, the basket                                                  | Nothing changes                               | —                                                                                              |
| A cookie of another shop, or of a cart that is gone                               | 200, a new empty cart                                            | Empty basket                                  | —                                                                                              |
| Cookies blocked                                                                   | 201, then an empty basket on the next read                       | The piece disappears                          | **Dead end**: no route takes the cart any other way                                            |
| The access token ran out                                                          | 200 as a guest; a new guest cart                                 | "My basket is empty"                          | Renew the session; the guest cart made meanwhile merges                                        |
| A support visit that has ended                                                    | 401 `auth.support_session_has_ended`                             | Signed out                                    | Seen as a product, 11                                                                          |
| Both a cookie session and a bearer token                                          | 400                                                              | Error                                         | The client sends one                                                                           |
| Another language                                                                  | Titles and slugs are in the language of the entry that was added | A Persian page with an English line           | The client must look the sister entry up itself                                                |
| Right to left                                                                     | References and amounts are plain strings                         | Mixed direction                               | The screen isolates them                                                                       |

**What else changes.** The entry's own counters, if any, are not told (_unverified_). A cart left alone later brings an abandoned-basket reminder, which the checkout cancels [src/services/checkout/checkout.service.ts:544]. No audit row, no event.

**Order and time.** Two first reads sent at once by a new visitor make two carts; the last cookie wins and the other is never reached. For a customer the pair `(userId, organizationId)` is unique, and two concurrent first touches both answer the one cart. The general ceiling on public routes is 100 a minute by default [src/config/rate-limit-tiers.ts].

**Can it be taken back.** Yes, line by line. There is no "empty the basket".

### J2. A buyer comes back a week later and the basket has changed

**Where they are.** The basket page, from the same browser.

1. `GET /cart/`. The server goes through the lines [src/services/cart/cart.service.ts:299]:
   - unpublished, retired, or of a kind whose module is off → deleted, `removed` with that reason;
   - sold → deleted, `removed` as `sold`;
   - outside its sale window (the variant's own, #266) → deleted, `out_of_season`;
   - **reserved** by somebody → kept, and nothing on the line says that checking out will fail;
   - price moved → the line follows it, `repriced` with `fromMinor` and `toMinor`;
   - no price now → the old price is kept;
   - a code that no longer holds → taken off, `couponsDropped` with a sentence in the request's language.
2. The page shows the three lists once. The second read has them empty: the read itself is the confirmation.

**Result.** The basket is what it would cost now. The change is written by a GET.

**If, and else.**

| What is different                                     | Answer                                                                                               | What the person sees                               | What next                                                      |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------- |
| The header widget read it first and ignores the lists | 200, then 200 with nothing                                                                           | A line vanished with no word                       | **Dead end** for the explanation: it cannot be asked for again |
| Two tabs                                              | The first one is told                                                                                | The second tab keeps the old figure until it reads | —                                                              |
| Their own paid order is why the piece is sold         | the line already left the basket when the order was paid (F-130); a line added after the order stays | nothing about it                                   | —                                                              |
| Everything was dropped                                | 200, no lines                                                                                        | Empty basket with a list of what went              | Shop                                                           |
| The network dies after the server pruned              | Nothing arrives                                                                                      | Next read shows fewer lines and no list            | As above                                                       |

**What else changes.** Cart rows only.

**Order and time.** A piece reserved by another buyer stays in this basket for up to that hold's time and becomes buyable again if it lapses.

**Can it be taken back.** No; the piece has to be added again.

### J3. A buyer asks to have the pieces kept for them

**Where they are.** The basket, with physical pieces.

1. "Keep these for me" → `POST /cart/reserve`, no body → 200 with the basket.
2. Every physical piece is taken from `in_stock` to `reserved` and an `ACTIVE` hold is written, all in one transaction, in a fixed order so that two baskets wait for one another instead of locking each other out [src/repositories/cart/reservation.repository.ts:376].
3. The page can say "kept", but not until when: no hold and no end is in the answer.
4. Six hours before the end, the holder gets `reservation.expiring` by email in their own language; a guest without an order has no address and hears nothing [src/services/cart/reservation-admin.service.ts:365].
5. At the end, the release job puts the pieces back on the shelf. The lines stay in the basket.

**Result.** No other basket can hold or check out these pieces until the hold ends.

**If, and else.**

| What is different                                        | Answer                                   | What the person sees                              | What next                                                                                   |
| -------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Holding is off, or stock moves are off                   | 403 `cart.reservations_disabled`         | A button that never works                         | **Dead end**: hide it. The cart's answer does not say whether it may be pressed             |
| Empty basket                                             | 409 `cart.empty`                         | —                                                 | Add a piece                                                                                 |
| One of five is taken                                     | 409 `cart.pieces_unavailable_to_reserve` | "One or more pieces"; none is held, none is named | Remove by guessing, or try again                                                            |
| Second press, or a retry after a lost answer             | 200; own holds kept as they are          | Same                                              | The end does not move. Extending is an operator's act (11-order-desk)                       |
| Two presses at once                                      | Both 200                                 | Same                                              | The loser finds its own cart's hold                                                         |
| Only files or services in the basket                     | 200, nothing held                        | "Kept" although nothing was                       | —                                                                                           |
| The unit is at its stop-sell level, or retired meanwhile | 409, as taken                            | As above                                          | —                                                                                           |
| They remove a held piece from the basket, then want it   | 200, then 201                            | It is theirs to add again, if nobody was faster   | —                                                                                           |
| They add a piece after holding                           | 201; the new one is not held             | "Kept" covers only some lines                     | Press again                                                                                 |
| They sign in                                             | Holds move to the account's cart         | Still kept                                        | —                                                                                           |
| They clear cookies                                       | A new cart                               | The piece shows as unavailable to its own holder  | Wait                                                                                        |
| Checkout after the hold ended                            | Held again at once if still free         | Nothing                                           | Unless `checkout_auto_reserve` is off: then they must press again ([checkout](checkout.md)) |

**What else changes.** The unit's `availability`, its copy on the entry and on every translation of it, so all pages of the shop show it reserved. No stock movement: a hold is not one. The unmet-demand report is refreshed when a hold is released. The operator's list of reservations (11-order-desk) shows it.

**Order and time.** One active hold per one-of-a-kind unit, enforced by a partial unique index. The release job runs on an interval; until it runs, a hold past its end still holds. It runs even when `cart` is off.

**Can it be taken back.** Yes, line by line: removing a held piece's line gives its hold back and the
piece is on the shelf again (F-128). There is no "let go" of the whole basket.

### J4. A buyer wants it wrapped, with a card

1. The basket lists the shop's wrappings priced in its currency, `giftPackagingOptions` (name, picture, price), set up at the desk ([gift packaging](../10-promotions-tax-shipping/gift-packaging.md)).
2. They pick one and write a note → `POST /cart/gift` with `giftPackagingKey` (or `null` to take it off), or the older `giftPackaging` flag, and `note` (up to 500, or null) → 200 with the basket: `giftPackagingOption` is the one chosen, and its price is a charge in the money (`chargesMinor`).
3. The preview shows it (`money.giftPackagingMinor`, inside the subtotal); the order holds it as a line of its own (`origin: "gift_packaging"`), taxed as the goods, never shipped or held. The note goes onto the order.

**If, and else.** A key not offered in the basket's currency → 422 at `giftPackagingKey`, the choice kept. `giftPackaging: true` alone takes the first option offered; with none offered the wrapping is free. Leaving `note` out keeps the old one; `null` clears it. Unticking does not clear the note. A note over 500 → 400 at the field. An empty body → 400. An empty basket is fine: 200. The same press twice: same end. The shop switches the chosen wrapping off, or stops pricing it in this currency: the next read takes it off, charges nothing and says so once (`giftPackagingDropped`). On sign-in, the guest's choice is taken only where the account had none.

**What else changes.** The choice is a row of its own (`CartGiftPackaging`), gone with the basket after the order and in the data export with it. **Order and time.** Last write wins between two tabs. **Can it be taken back.** Yes, until the checkout.

### J5. A visitor with a basket signs in

1. They sign in anywhere ([signing in](../01-access/signing-in.md)). Nothing happens to the cart yet.
2. The next cart or checkout call carries the session and the cookie: in one transaction the guest's lines join the account's, the cookie is cleared [src/repositories/cart/cart.repository.ts:236].
3. A line whose product is already there in the same size is left out. Gift and note are taken only where the account had none. Codes join; more than the limit may be carried until the next read takes the surplus off. Holds move.

**If, and else.**

| What is different                                | Answer                                                                 | What the person sees                               | What next                                                             |
| ------------------------------------------------ | ---------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------- |
| Size M in the account's, size L in the guest's   | 200; both are there                                                    | Two lines                                          | —                                                                     |
| Three bags in the guest's, none in the account's | 200; one line of three                                                 | Three bags                                         | —                                                                     |
| The same counted unit in both, 4 and 1           | 200; the account's line, at 1                                          | The guest's number is gone                         | Set it again (J7). The merge never adds the two: it asks for no stock |
| The guest cart was of another shop               | 200; not merged, cookie cleared                                        | That basket is gone from the browser               | —                                                                     |
| Two calls at the first moment                    | One merges; the other waits for it, and both answer the account's cart | —                                                  | —                                                                     |
| A shared computer                                | 200                                                                    | The stranger's basket is now theirs                | Remove the lines                                                      |
| Mixed currencies after the merge                 | Not checked at merge                                                   | Found at the checkout (_unverified_ which refusal) | —                                                                     |

**Can it be taken back.** No.

### J6. A buyer asks what delivery costs for this basket

**Where they are.** The basket page or the first step of the checkout, with pieces that ship. The
destination is typed, or taken from a saved address ([address book](../02-people/address-book.md)).

1. They choose a country, perhaps a region, a postcode, or a place from the division list →
   `GET /cart/shipping-quote?country=XX&region=XX-07&postcode=07100&divisionId=…` → 200
   `{offers, pickup, unavailableReason?}`, `private, no-store`.
2. The server reads the basket as `GET /cart/` would, with today's prices for this buyer, and keeps
   only the lines whose kind ships. Each becomes a parcel line: quantity, unit price, the product's
   collections and brand, and its weight and size from the entry. The subtotal is the sum of those
   lines. A "free over X" is measured against it before the basket's codes take their discount, or
   after, where the shop's `shipping_free_threshold_basis` says `after_discount`; the checkout reads
   the same rule.
3. It asks the same question the checkout asks: the methods allowed by the sale rules, the zones the
   destination falls in, each method's rules (weight, size, fragility, basket value, the buyer's
   customer group and benefits), a carrier's live prices where a method is priced by a carrier, all
   in the basket's currency, titles in the request's language
   [src/services/shipping/cart-quote.service.ts].
4. The page lists `offers` (need an address) and `pickup`, each with its `methodId`, `methodKey`,
   fee, `approximate` with `rateUsedAt` when converted, what it requires, its `formSlug` and its
   `window` of bookable days; the buyer picks one and the checkout sends it ([checkout](checkout.md)).
   A method with a "free over X" rule also carries `freeShipping{thresholdMinor, remainingMinor}` (the key is absent for any other, never null):
   the page says "100.00 more for free delivery", and `remainingMinor` is 0 once the basket is there.

**Result.** Nothing in the basket changes. The buyer has the fee the checkout will charge for that
method to that destination, unless something below moves in between.

**If, and else.**

| What is different                                      | Answer                                                                                                                     | What the person sees                                 | What next                                                    |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------ |
| No country, not two letters, or a parameter of its own | 400 `REQUEST_VALIDATION`                                                                                                   | A fault of the page                                  | Send two letters                                             |
| Nobody delivers there                                  | 200, both lists empty, or pickup only                                                                                      | "We do not deliver there yet"                        | Another address, or pickup                                   |
| Shipping switched off by the sale rule                 | 200, empty, `unavailableReason: "shipping.inactive"`                                                                       | "Delivery is closed for now"                         | Later                                                        |
| An empty basket, or only files and services            | 200, offers priced for nothing: no weight, a subtotal of 0                                                                 | Fees for an empty parcel                             | Do not ask: `requiresShipping` on the basket says whether to |
| A line sold or unpublished since                       | Left out of the quote; still in the basket until `GET /cart/`                                                              | A fee for fewer pieces than shown                    | Read the basket                                              |
| A method priced by weight                              | Priced for the real weight of the lines                                                                                    | The checkout's figure, unlike `GET /shipping/offers` | —                                                            |
| Free over a basket value                               | Compared with the subtotal of the shipped lines, before codes (or after, by the shop's basis); `freeShipping` says how far | 0 when they pass it; "n more" until then             | —                                                            |
| A code with free delivery is in the basket             | 200, every offer at 0, `appliedRules` naming `coupon:free_shipping`                                                        | 0, as at the checkout                                | —                                                            |
| A member's benefit, signed in                          | Applied, read afresh on this call                                                                                          | The member's fee                                     | —                                                            |
| Signed out meanwhile, or another browser               | 200 for the guest cart of that cookie                                                                                      | Another basket's fee, or an empty one's              | Sign in again                                                |
| A carrier does not answer                              | That method is left out (_unverified_ how long it is waited for)                                                           | One option fewer                                     | Ask again                                                    |
| The `cart` switch is off                               | 404                                                                                                                        | Hide the box                                         | —                                                            |
| Another currency or language                           | The basket's currency; titles in the request's language                                                                    | Converted fees marked `approximate`                  | —                                                            |

**What else changes.** Like every cart route, a first call with no cookie makes an empty guest cart
and sets the cookie, and a signed-in call with a guest cookie merges the guest's basket (J5). The
quote itself writes nothing: no audit, no event, no hold, and the dropped lines are not pruned.

**Order and time.** Never cached, so each call is today's answer. The checkout prices again from the
address it is sent and never takes the fee from the page; a rate, a rule, a benefit or a carrier's
price that changes in between gives the checkout's figure, not this one, and a client that sends
`expectedTotalMinor` meets the 409 of a changed total ([checkout](checkout.md)). The general ceiling of
public routes applies.

**Can it be taken back.** Nothing to take back.

### J7. A buyer of counted goods changes how many

**Where they are.** The basket, with a line of something the shop counts (a unit with `tracksQuantity`), such as goods sold by the bag.

1. They press "+" → `PATCH /cart/lines/{lineKey}` with `quantity` → 200 with the basket. `lineKey` is the one the line answered with: the size's unit id for a product sold by variant, the product id otherwise.
2. The line says the new `quantity` and `lineTotalMinor`, and the subtotal, codes and total follow it. A code's minimum and percentage are of the whole line.
3. They press "−" down to nothing → `quantity: 0` → 200; the line is gone, its hold given back, as the delete does.

**Result.** The line is that many. Nothing is kept off the shelf by it, as for any line.

**If, and else.**

| What is different                                                          | Answer                                     | What the person sees        | What next                                        |
| -------------------------------------------------------------------------- | ------------------------------------------ | --------------------------- | ------------------------------------------------ |
| A single piece, or a kind the shop does not count                          | 409 `cart.quantity_unavailable`            | "That many can't be added"  | One is the most there is                         |
| More than the shelf has, less other baskets' holds and the stop-sell level | 409 `cart.quantity_unavailable`, no number | Same; the line is unchanged | Try fewer. How many are free is never said       |
| A key this basket does not hold                                            | 404 `cart.line_not_found`                  | "Not in your cart"          | Read the basket                                  |
| The same number again                                                      | 200, unchanged                             | Same                        | —                                                |
| Over 999, or below 0                                                       | 400 at `quantity`                          | Error                       | —                                                |
| The line was held by "keep these for me" (J3)                              | 200; the hold is given back                | "Kept" no longer covers it  | Press again, or let checkout hold the new number |
| Another basket takes the stock meanwhile                                   | 200 here; checkout refuses the piece       | Found at checkout           | Fewer ([checkout](checkout.md))                  |

**What else changes.** The line's row. A held line's hold is released, which puts that stock back on the shelf.

**Order and time.** The room is read, not held. Checkout holds under the unit's lock, so two baskets that each read room for the last bag cannot both buy it: the second checkout is refused.

### J7b. A buyer swaps a line to another size

**Where they are.** The basket, with a size M of a shirt; they want the L.

1. They pick "L" on the line → `PATCH /cart/lines/{lineKey}` with `productUnitId` (the L's unit id), and `quantity` if it changes too → 200 with the basket. The line is now the L at the M's quantity, under the L's `lineKey`.
2. The L passes every check an add of it would (on sale here, a unit of this product, in stock, the quantity it can give, the price and currency, the modules' refusals), judged against the basket without the M. Only then is the M taken out and its early hold (J3), if any, given back. The L is not held; checkout holds it.

**If, and else.**

| What is different                            | Answer                                                                   | What the person sees                 | What next                |
| -------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------ | ------------------------ |
| The L is sold out, or not that many are free | 409 `cart.piece_no_longer_available` / `quantity_unavailable`, no number | The M is still there, held as it was | Another size, or fewer   |
| The L is already a line                      | 409 `cart.piece_already_in_cart` with the L's `lineKey`                  | "Already in your cart"               | Change that line instead |
| A unit of another product, or one retired    | 404 `cart.product_not_found`                                             | Error                                | Read the product again   |
| Nothing to change (an empty body)            | 400                                                                      | —                                    | —                        |

**Can it be taken back.** Yes, by setting it again.

### J7c. A buyer saves a line for later

**Where they are.** The basket, with a vase they want, but not in this order.

1. They press "Save for later" on the line → `PATCH /cart/lines/{lineKey}` with `saved: true` (alone) → 200 with the basket. The vase is in the cart's `saved`, at today's price, and out of `lines`, the money, the codes and the shipping quote. Its early hold (J3), if any, is given back.
2. Checkout, a reserve and the abandoned-basket reminder see the basket only: a cart holding nothing but saved lines is empty to all three (`cart.empty`), and an order leaves the saved lines in the cart, still saved.
3. They press "Move to basket" → the same route with `saved: false` → 200. The line comes back through every check an add makes, at today's price. Adding the same piece from its page (`POST /cart/lines`) brings it back too, rather than answering "already in your cart".
4. Signing in carries a guest's saved lines across, still saved (J5).

**If, and else.**

| What is different                                       | Answer                                       | What the person sees                | What next                                              |
| ------------------------------------------------------- | -------------------------------------------- | ----------------------------------- | ------------------------------------------------------ |
| The piece sold, unpublished or out of season meanwhile  | Left out of `saved`; bringing it back is 409 | It is not in "Saved for later"      | It shows again when it is back; the row is not deleted |
| `saved` sent with `quantity` or `productUnitId`         | 400                                          | —                                   | Two calls                                              |
| A saved line's quantity                                 | 404 `cart.line_not_found`                    | —                                   | Bring it back first                                    |
| Removing the product (`DELETE /cart/lines/{productId}`) | 200                                          | Gone from the basket and from saved | —                                                      |

**Can it be taken back.** Yes, either way, as often as they like.

### J8. A buyer is offered what goes with the basket

**Where they are.** The basket page, with a lamp in it.

1. The page asks `GET /cart/suggestions` (`limit`, default 8, at most 20; `currency` as on the product list) → 200 with `suggestions`, the product list's cards.
2. First come products saved together with the basket's (the pairs behind the related row, each above the privacy floor), then products sharing its collections and brands, most shared first.
3. They press "Add" on a card → `POST /cart/lines` (J1).

**If, and else.**

| What is different                                  | Answer   | What the person sees | What next |
| -------------------------------------------------- | -------- | -------------------- | --------- |
| An empty basket, or nothing related                | 200 `[]` | No row               | —         |
| A product in the basket or saved, or a sold one    | Left out | —                    | —         |
| A product of another shop, or one they may not see | Left out | —                    | —         |
| `limit` past 20, or not a number                   | 400      | —                    | —         |

**Order and time.** Computed on each read, never cached; the pairs are recomputed by the worker off the read path.

## Seen as a product

1. **Fixed (F-128):** a piece taken out of the basket gives its hold back and is on the shelf again.
2. **Fixed (F-129):** the merge compares sizes, so a guest's M joins the account's L.
3. **Fixed (F-130):** when an order is paid, what it bought leaves the basket, with its codes; what was added later stays. An order placed before this was mended names no basket.
4. A held piece's end is not in any answer. A countdown is the point of a hold.
5. A 409 that names no piece, in a basket of one-of-a-kind pieces, is the most common refusal and the least useful.
6. A `reserved` line should say so on read.
7. `repriced` and `removed` are told once, to whoever reads first. A header widget eats them.
8. **Fixed (#246):** a line has a quantity a person can set for counted goods, and the cart's money, its codes and checkout all multiply by it. Before, the row had a quantity that only the order composer read: a line of three cost one on the cart page and three at checkout.
9. No "empty the basket", no sharing a basket between devices as a guest. **Fixed:** "save for later" is J7c.
10. Whether holding is offered (`reserve_enabled`) is not in the cart's answer.
11. **Fixed (F-015):** in `authenticateOptional` (`src/plugins/auth.plugin.ts`) only `jwtVerify` sits in the `try`, and `assertImpersonationStillLive` runs outside it, so an ended visit is refused and not made a guest; a token whose session was ended (`sessionIsLive`) is read as a guest.
12. **Fixed:** the quote applies a code's free delivery as the checkout does: every offer is 0 and
    names `coupon:free_shipping` in `appliedRules`, where it showed a fee the order would not charge.
    [src/services/shipping/shipping.service.ts, `freeShippingByCode`]
13. The quote of an empty or file-only basket prices an empty parcel instead of saying there is
    nothing to ship.

## Operations told here

| Operation                        | Journey | Scenario document                                                                               |
| -------------------------------- | ------- | ----------------------------------------------------------------------------------------------- |
| `GET /cart/`                     | J1, J2  | [GET_cart.md](../../endpoints/scenarios/cart/GET_cart.md)                                       |
| `POST /cart/lines`               | J1      | [POST_cart_lines.md](../../endpoints/scenarios/cart/POST_cart_lines.md)                         |
| `DELETE /cart/lines/{productId}` | J1      | [DELETE_cart_lines_productId.md](../../endpoints/scenarios/cart/DELETE_cart_lines_productId.md) |
| `GET /cart/suggestions`          | J8      | [GET_cart_suggestions.md](../../endpoints/scenarios/cart/GET_cart_suggestions.md)               |
| `PATCH /cart/lines/{lineKey}`    | J7, J7c | [PATCH_cart_lines_lineKey.md](../../endpoints/scenarios/cart/PATCH_cart_lines_lineKey.md)       |
| `POST /cart/reserve`             | J3      | [POST_cart_reserve.md](../../endpoints/scenarios/cart/POST_cart_reserve.md)                     |
| `POST /cart/gift`                | J4      | [POST_cart_gift.md](../../endpoints/scenarios/cart/POST_cart_gift.md)                           |
| `GET /cart/shipping-quote`       | J6      | [GET_cart_shipping-quote.md](../../endpoints/scenarios/cart/GET_cart_shipping-quote.md)         |
