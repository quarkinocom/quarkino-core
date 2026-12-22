# The back-in-stock waitlist

A thing is sold out and somebody wants it. They leave an address, and when some come back, as many people are told as
there are pieces, in the order they asked. Nobody is told about a piece they cannot buy.

## Who, and what must be true first

- **Actors.** A visitor or a customer; the sweep that runs every minute; whoever records the stock.
- **Records.** A published product, not deleted, with its own unit; or a unit of one, named by its id.
- **Settings.** `waitlist_claim_window_hours`, 24 unless set; not declared, so created by hand (04-instance). An e-mail
  channel (14-messaging).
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
2. "If it comes back we will write to you." The page must not say whether they were on it already: it does not know.

**Result.** A place in the queue for that unit, in the order of asking, with the language of this request.

**If, and else.**

| What is different                                            | The answer                                              | What the person sees                      | What they can do next                              |
| ------------------------------------------------------------ | ------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------- |
| on the list already; a second click a moment later           | `202`                                                   | the same words                            |                                                    |
| two presses at the very same moment                          | one `202`; the other likely `500`                       | an error, though it worked                | again: `202`                                       |
| they were told once and did not buy                          | `202`, and **nothing happens**                          | a promise that will not be kept           | leave by the old e-mail's link, then ask           |
| they left once                                               | `202`, waiting again, at their first place in the queue |                                           |                                                    |
| they bought one once, and want another                       | `202`, and nothing happens                              | the same broken promise                   |                                                    |
| a product sold by variant, named as a product                | `404` `inventory.unit_not_found`                        |                                           | the page names the size                            |
| a published product nobody ever opened or carted             | the same `404`: it has no unit yet                      | "not found" on a page they are looking at | **dead end** until an operator opens its Stock tab |
| a draft, a deleted product, an unknown id                    | the same `404`                                          |                                           |                                                    |
| consent not ticked, both ids or neither, a malformed address | `400`                                                   | the field                                 |                                                    |
| more than 10 a minute                                        | `429`                                                   |                                           |                                                    |
| a retired size, by its id                                    | `202`                                                   | a wait without an end                     |                                                    |
| it is in stock                                               | `202`, and told within a minute                         | an odd e-mail                             | hide the form                                      |

**What else changes.** The unmet-demand report is refreshed. No confirmation mail, no check that the address is theirs.

**Order and time.** The queue is by the first asking.

**Can it be taken back.** Only by the link in an e-mail that has not come yet: **dead end** before the first one.

### J2. They are told

**Where they are.** Not on the site. Stock came back: a delivery, a cancelled order, a returned claim, an import, a
released hold.

1. Within a minute the sweep looks at each unit that is `in_stock`, has some, and has somebody untold. It may offer the
   quantity less the stop-sell figure, less the people told within the last 24 hours who have neither bought nor left.
2. It takes that many from the front, marks each told, and sends `inventory.back_in_stock` by e-mail in the language of
   their asking.
3. They open it, buy, and are marked bought in the sale's own transaction, by the order's address or their account.

**Result.** As many people as pieces. If somebody told does not buy in the window, the next is told.

**If, and else.**

| What is different                                                            | What happens                                         | What the person sees |
| ---------------------------------------------------------------------------- | ---------------------------------------------------- | -------------------- |
| the mail fails                                                               | they stay marked told                                | nothing, ever        |
| nobody told them apart from the public                                       | no piece is held for them: anybody may take it first | sold out again       |
| held by another's cart                                                       | not offered until the hold ends                      |                      |
| below the stop-sell figure                                                   | not offered                                          |                      |
| the product was unpublished, deleted, or the size retired while it had stock | still announced                                      | a link to nothing    |
| they left once, came back, and it is the second time they would be told      | marked told, and the message refused as a duplicate  | nothing              |
| the product has another name in their language                               | the title of its first translation                   |                      |

**What else changes.** A delivery row in the notification log (14-messaging).

**Order and time.** Marked before sending, so a crash loses one message and never sends four. Two sweeps at once are
not expected, as it is one job. Units that were told all they can are asked again each minute, at no cost to anybody.

**Can it be taken back.** A sent e-mail is not.

### J3. Stop

**Where they are.** The e-mail.

1. They press the link → `GET /inventory/waitlist/unsubscribe/{token}` → `200` `{ok: true}`, whatever the token. A page or a one-click mail header can send the same as `POST /inventory/waitlist/unsubscribe/{token}`.

**Result.** No more messages about this unit. Their other places stay.

**If, and else.** A wrong or old token: `200`, the same. Twice: `200`. Over 20 a minute: `429`. A mail scanner that
opens links takes them off the list before they have read it (F-454, waiting for the maintainer; the newsletter's link
works the same way). The answer is bare JSON: the link should go to a page of the site that calls it.

**What else changes.** Their slot is free for the next. Nothing is sent.

**Order and time.** Leaving between being marked told and the mail arriving does not stop the mail.

**Can it be taken back.** Ask again (J1).

## Seen as a product

1. **Found:** [src/services/inventory/waitlist.ts:146, :283] told once and not bought is never told again: `notifiedAt`
   is cleared only by leaving and returning. A person who asks again is answered `202` and nothing is written. The same
   for one who bought: `purchasedAt` is never cleared.
2. **Fixed (F-218):** `notifyWaitlistForUnit` in `src/services/inventory/waitlist.ts` builds the delivery key from the place and the moment of the sweep (`waitlist:<id>:<time>`), so a person who left and came back is mailed again and a retried sweep is still deduplicated.
3. **Found:** [src/services/notifications/events/inventory.events.ts:25] the default e-mail's shop link has the site's
   **name** as its address, and its unsubscribe link is a path without a host: neither works in a mail program. Nor is
   the product linked at all.
4. **Found:** [src/services/inventory/waitlist.ts:228-235, :351] neither the sweep nor the offer asks whether the unit
   is retired or the product published.
5. **Found:** [src/services/inventory/waitlist.ts:138-162] find, then create, on a unique pair: a double press likely
   answers `500` from an operation that promises `202`. _Unverified_ by a run.
6. **Found:** [src/services/inventory/waitlist.ts:114-117] a published product whose unit nobody has minted answers
   `404`.
7. **Found:** [src/routes/inventory/verification.routes.ts:136] a `GET` that changes state, followed by mail scanners.
8. **Found:** [src/services/inventory/waitlist.ts:99-105] the comment says a waitlist per variant is not built; joining
   by a variant's id works.
9. Missing: the customer's own list ("what am I waiting for"), a confirmation, proof of the address, an operator's view
   of who waits for what (only the report's counts), a held piece for the person told.
10. A per-product choice of "tell me" against "take my order now, deliver later" is not here.
11. Works well: fair order, no flood, no oracle, the sale and "no longer waiting" are one fact.

## Operations told here

| Operation                                      | Journey | Scenario document                                                                            |
| ---------------------------------------------- | ------- | -------------------------------------------------------------------------------------------- |
| `POST /inventory/waitlist`                     | J1      | [scenario](../../endpoints/scenarios/inventory/POST_inventory_waitlist.md)                   |
| `GET /inventory/waitlist/unsubscribe/{token}`  | J3      | [scenario](../../endpoints/scenarios/inventory/GET_inventory_waitlist_unsubscribe_token.md)  |
| `POST /inventory/waitlist/unsubscribe/{token}` | J3      | [scenario](../../endpoints/scenarios/inventory/POST_inventory_waitlist_unsubscribe_token.md) |
