# The back-in-stock waitlist

A thing is sold out and somebody wants it. They leave an address, and when some come back, as many people are told as
there are pieces, in the order they asked. Nobody is told about a piece they cannot buy.

## Who, and what must be true first

- **Actors.** A visitor or a customer; the sweep that runs every minute; whoever records the stock.
- **Records.** A published product, not deleted, not sold by variant (its own unit is minted by the first join if
  nobody has yet); or a unit of one, named by its id.
- **Settings.** `waitlist_claim_window_hours` (commerce group, a whole number of 1 or more, 24 unless set). The
  storefront address of the unit's organisation, for the mail's shop link. An e-mail channel (14-messaging).
- **Switch.** `catalog`.

## The map

```mermaid
stateDiagram-v2
  [*] --> Waiting: POST /inventory/waitlist
  Waiting --> Told: the sweep finds a free piece
  Told --> Bought: an order with this address or account
  Waiting --> Bought: bought without being told
  Told --> ClaimOver: the claim window passes
  ClaimOver --> ClaimOver: never told again
  Waiting --> Left: the link in an e-mail
  Told --> Left: the link in an e-mail
  Left --> Waiting: asks again
```

## Journeys

### J1. "Tell me when it is back"

**Where they are.** A sold-out product, or a sold-out size of one.

1. An e-mail field and a consent box → `POST /inventory/waitlist` with `email`, `consent: true` and exactly one of
   `productEntryId` (a plain product) or `productUnitId` (a size: the variant's `id` on the product page) → `202`
   `{ok: true}`.
   Signed in, the e-mail field may be left out: the account's address is taken, and an account made by a phone number,
   which has none, waits as the account (one row per account and unit) and is told by text and inbox. A guest who
   leaves it out is `422 inventory.waitlist_email_required`.
2. "If it comes back we will write to you." The page must not say whether they were on it already: it does not know.

**Result.** A place in the queue for that unit, in the order of asking, with the language of this request.

**If, and else.**

| What is different                                                                 | The answer                                                                   | What the person sees                   | What they can do next                               |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------- | --------------------------------------------------- |
| on the list already; a second click a moment later                                | `202`                                                                        | the same words                         |                                                     |
| two presses at the very same moment                                               | `202` both times, one row (F-452)                                            | the same words                         |                                                     |
| they were told once and did not buy                                               | `202`, and **nothing happens**                                               | a promise that will not be kept        | leave by the old e-mail's link, then ask            |
| they left once                                                                    | `202`, waiting again, at their first place in the queue                      | told again at the next restock (F-218) |                                                     |
| they bought one once, and want another                                            | `202`, and nothing happens                                                   | the same broken promise                |                                                     |
| a product sold by variant, named as a product                                     | `404` `inventory.unit_not_found`                                             |                                        | the page names the size                             |
| a published product nobody ever opened or carted                                  | `202`: the join mints its unit (F-453)                                       | the same words                         |                                                     |
| the same, its field says in stock, and the instance has no default stock location | `409` `inventory.no_default_location`: the mint's opening movement needs one | an error on a public page              | **dead end** until an operator repairs the instance |
| the same, and the reason `opening_balance` was lost                               | `422` `inventory.reason_not_declared`                                        | the same                               | **dead end**, as above                              |
| a draft, a deleted product, an unknown id                                         | the same `404`                                                               |                                        |                                                     |
| consent not ticked, both ids or neither, a malformed address                      | `400`                                                                        | the field                              |                                                     |
| more than 10 a minute                                                             | `429`                                                                        |                                        |                                                     |
| a retired size, by its id                                                         | `202`; the sweep skips a retired unit                                        | a wait without an end                  |                                                     |
| it is in stock                                                                    | `202`, and told within a minute                                              | an odd e-mail                          | hide the form                                       |

**What else changes.** The unmet-demand report is refreshed. The first join on a product nobody used writes its own
unit, and an opening movement of one unless the product's field says sold (as the first read of its units does,
[variants and units](variants-and-units.md), J1). No confirmation mail, no check that the address is theirs.

**Order and time.** The queue is by the first asking.

**Can it be taken back.** Only by the link in an e-mail that has not come yet: **dead end** before the first one.

### J2. They are told

**Where they are.** Not on the site. Stock came back: a delivery, a cancelled order, a returned claim, an import, a
released hold.

1. Within a minute the sweep looks at each unit that is `in_stock`, not retired, has some, and has somebody untold; a
   unit whose product is not published is skipped. It may offer the quantity less the stop-sell figure, less the people
   told within the claim window (24 hours unless set) who have neither bought nor left.
2. It takes that many from the front, marks each told, and sends `inventory.back_in_stock` by e-mail in the language of
   their asking, with two absolute links: `shopUrl`, the storefront of the unit's organisation, and `leaveUrl`, this
   API's `GET /inventory/waitlist/unsubscribe/{token}`. The inbox row's `data` holds `shopUrl`, `productId` and
   `path`, the product's id and its address on the site, in the language `GET /me/waitlist` picks; the last two are
   absent for a product that not every visitor may open.
3. They open it, buy, and are marked bought in the sale's own transaction, by the order's address or their account.

**Result.** As many people as pieces. If somebody told does not buy in the window, the next is told.

**If, and else.**

| What is different                                                            | What happens                                          | What the person sees |
| ---------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------- |
| the mail fails                                                               | they stay marked told                                 | nothing, ever        |
| nobody told them apart from the public                                       | no piece is held for them: anybody may take it first  | sold out again       |
| held by another's cart                                                       | not offered until the hold ends                       |                      |
| below the stop-sell figure                                                   | not offered                                           |                      |
| the product was unpublished, deleted, or the size retired while it had stock | not announced; the place keeps waiting (F-451)        | nothing              |
| they left once, came back, and it is the second time they would be told      | told again: the delivery key holds the sweep's moment | the mail             |
| the product has another name in their language                               | the title of its first translation                    |                      |

**What else changes.** A delivery row in the notification log (14-messaging).

**Order and time.** Marked before sending, so a crash loses one message and never sends four. Two sweeps at once are
not expected, as it is one job. Units that were told all they can are asked again each minute, at no cost to anybody.

**Can it be taken back.** A sent e-mail is not.

### J3. Stop

**Where they are.** The e-mail.

1. They press the link → `GET /inventory/waitlist/unsubscribe/{token}` → `200` `{ok: true}`, whatever the token. A page
   or a one-click mail header can send the same as `POST /inventory/waitlist/unsubscribe/{token}`.

**Result.** No more messages about this unit. Their other places stay.

**If, and else.** A wrong or old token: `200`, the same. Twice: `200`. Over 20 a minute: `429`. A mail scanner that
opens links takes them off the list before they have read it (F-454, waiting for the maintainer; the newsletter's link
works the same way). The mail's link is the API's own route, so the person sees bare JSON: the link should go to a page
of the site that calls it.

**What else changes.** Their slot is free for the next. Nothing is sent.

**Order and time.** Leaving between being marked told and the mail arriving does not stop the mail.

**Can it be taken back.** Ask again (J1).

### J4. "What am I waiting for", signed in

**Where they are.** Their account page.

1. `GET /me/waitlist` → `200 {items}`: the account's open requests, newest first, at most 200, each with
   `productUnitId`, the product's `title` (null where it is gone), what draws it (`productId`, `slug`,
   `path`, and `image`, its card's picture in every size; the first three null where the product is gone, unpublished or not theirs to
   read), the `email` it will be written to (null for an account
   with none), `joinedAt` and `notifiedAt`.
2. "Stop" on one → `DELETE /me/waitlist/{productUnitId}` → `204`: every open request of the account for that unit,
   whatever address it holds, is left.

**If, and else.**

| What is different                                      | Answer                                     | What the person sees | Next                 |
| ------------------------------------------------------ | ------------------------------------------ | -------------------- | -------------------- |
| A request an address made before they signed in        | Not listed: nothing ties it to the account | —                    | The mail's link (J3) |
| A unit they were not waiting for, or another account's | `204`, nothing changes                     | Nothing              | —                    |
| Not signed in                                          | `401`                                      | Sign in              | —                    |

**When they are told (J2).** The email goes to the address the request holds, and the text and inbox row (each on its
route: the text route seeded off) to the account. A person waiting by account and also favouriting the product gets the
waitlist's message only. On a gateway that sends approved patterns the text is a pattern or nothing (`smsForm: pattern`,
seeded): with none bound the delivery fails, saying why ([approved patterns](../14-messaging/approved-patterns.md)).

## Seen as a product

1. **Partly fixed (F-218):** `notifyWaitlistForUnit` in `src/services/inventory/waitlist.ts` builds the delivery key
   from the place and the moment of the sweep (`waitlist:<id>:<time>`), so a person who left and came back is mailed
   again and a retried sweep is still deduplicated. Left: told once and not bought is never told again without leaving
   first, as the module's head comment intends ("nobody is told twice about one restock"); a person who asks again is
   answered `202` and nothing is written (`joinWaitlist`, `src/services/inventory/waitlist.ts:158-175`). The same for one
   who bought: `purchasedAt` is never cleared.
2. **Fixed (F-219):** the default mail links `{{shopUrl}}`, the storefront address of the unit's organisation, and
   `{{leaveUrl}}`, the absolute unsubscribe route; `unsubscribeToken` is still offered to a customised template
   (`src/services/notifications/events/inventory.events.ts`, `src/services/inventory/waitlist.ts`). The product itself
   is still not linked.
3. **Fixed (F-451):** `notifyWaitlistForUnit` returns before telling anybody when the unit is retired or no published
   product holds it, and the sweep asks only for units not retired (`src/services/inventory/waitlist.ts`).
4. **Fixed (F-452):** a unique violation at the create is the other press's row, and the join answers as if it had
   written it: `202` both times, one row (`joinWaitlist`, `src/services/inventory/waitlist.ts`).
5. **Fixed (F-453):** a published product with no unit and no variants has its own unit minted by the first join
   (`unitOfProduct`, `src/services/inventory/waitlist.ts`); a product sold by variant still answers `404`.
6. **Found (F-454):** [src/routes/inventory/verification.routes.ts:137-157] a `GET` that changes state, followed by mail
   scanners. Kept on purpose for now, as the newsletter's link is; the `POST` twin exists for a page or a one-click
   header. Waiting for the maintainer (`docs/api-versioning.md`, "Behaviour: the waitlist, the shop pages and
   currencies").
7. **Fixed (F-627):** the comment above `unitOfProduct` now says a variant is joined by its own unit id
   (`src/services/inventory/waitlist.ts`).
8. **Built:** the customer's own list and leave (J4). Missing: a confirmation, proof of the address, an operator's view
   of who waits for what (only the report's counts), a held piece for the person told.
9. A per-product choice of "tell me" against "take my order now, deliver later" is not here.
10. Works well: fair order, no flood, no oracle, the sale and "no longer waiting" are one fact.

## Operations told here

| Operation                                      | Journey | Scenario document                                                                            |
| ---------------------------------------------- | ------- | -------------------------------------------------------------------------------------------- |
| `POST /inventory/waitlist`                     | J1      | [scenario](../../endpoints/scenarios/inventory/POST_inventory_waitlist.md)                   |
| `GET /inventory/waitlist/unsubscribe/{token}`  | J3      | [scenario](../../endpoints/scenarios/inventory/GET_inventory_waitlist_unsubscribe_token.md)  |
| `POST /inventory/waitlist/unsubscribe/{token}` | J3      | [scenario](../../endpoints/scenarios/inventory/POST_inventory_waitlist_unsubscribe_token.md) |
| `GET /me/waitlist`                             | J4      | [scenario](../../endpoints/scenarios/profile/GET_me_waitlist.md)                             |
| `DELETE /me/waitlist/{productUnitId}`          | J4      | [scenario](../../endpoints/scenarios/profile/DELETE_me_waitlist_productUnitId.md)            |
