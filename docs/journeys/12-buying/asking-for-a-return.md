# Asking for a return

Something is wrong with what arrived, or the buyer changed their mind. They say what, show it when a reason asks for it, and follow what becomes of it. The record is called a claim; the buyer's word is "return".

## Who, and what must be true first

- **Customer**, own orders. A guest has no route: an operator opens it for them ([return desk](return-desk.md)).
- The `checkout` switch.
- A [reason](return-reasons.md) that is active, its window still open. Windows run from the order's `delivered` event, not from the order.
- What is claimed is a line and a quantity.

## The map

```mermaid
stateDiagram-v2
  [*] --> raised: "customer or desk"
  raised --> cancelled: "customer, confirmed"
  raised --> received: "desk, goods here"
  raised --> rejected: "desk"
  received --> inspected: "desk"
  inspected --> finalised: "desk, every item decided"
  inspected --> rejected: "desk"
  finalised --> [*]
  rejected --> [*]
  cancelled --> [*]
```

## Journeys

### J1. A buyer returns one piece with photographs

**Where they are.** The page of a delivered order, "Return something".

1. `GET /me/returns/reasons` → active reasons in their order: `key`, `name`, `nameKey`, `deadlineDays` (null: no end), `requiresEvidence`.
2. They choose "Arrived damaged". Evidence is asked. For each photo: `POST /me/orders/{id}/claims/evidence` (multipart `file`, up to 10 MB, 20 in ten minutes) → `{assetId, mimeType, originalName}`.
3. They choose the line, the quantity, and write why → `POST /me/orders/{id}/claims` with `reasonKey`, `items: [{orderLineId, quantity, reason}]` (1 to 50), `note` (2000), `evidenceAssetIds` (10) → 201 with the claim: its number, state `raised`, the deadline frozen from the reason.
4. The page shows the number. How to send it back is not in the answer.

**Result.** A claim in the desk's queue. Nothing has moved: no stock, no money.

**If, and else.**

| What is different                                                                                                                    | Answer                                                                             | What the person sees                                 | What next                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------- |
| Another's order; a draft                                                                                                             | 404 `order.not_found`                                                              | —                                                    | —                                                                |
| Reason unknown or switched off since                                                                                                 | 404 `claim.reason_not_found`                                                       | —                                                    | Reload the reasons                                               |
| Not delivered, and the reason has a window                                                                                           | 409 `claim.not_delivered` with the reason's name                                   | —                                                    | Wait; or cancel before dispatch                                  |
| Past the window                                                                                                                      | 409 `claim.window_closed` with `days`                                              | "Within 14 days"                                     | Another reason, or support                                       |
| A reason without a window, and the order is unpaid                                                                                   | 409 `claim.order_not_paid` (F-127)                                                 | —                                                    | Pay, or cancel instead                                           |
| A reason without a window, and the order is cancelled or refunded                                                                    | 409 `claim.not_eligible`                                                           | —                                                    | —                                                                |
| No items                                                                                                                             | 400 at the schema, or 422 `claim.no_items`                                         | —                                                    | —                                                                |
| Evidence asked, none sent                                                                                                            | 422 `claim.evidence_required`                                                      | Error at photos                                      | Add                                                              |
| Evidence of another order or person, used, sent twice, unknown                                                                       | 422 `claim.evidence_not_usable`, one message                                       | —                                                    | Upload again                                                     |
| Line of another order                                                                                                                | 404 `claim.line_not_on_order`                                                      | —                                                    | —                                                                |
| Zero; more than bought                                                                                                               | 400 / 422 `claim.quantity_exceeds_ordered`                                         | —                                                    | —                                                                |
| The whole quantity of the line is already coming back in other claims (a refused item, a rejected or cancelled claim counts nothing) | 409 `claim.item_already_claimed` with the title                                    | "Already returned"                                   | Read J3's list                                                   |
| More than is left of the line                                                                                                        | 409 `claim.quantity_exceeds_unclaimed` with `item` and `remaining` (F-126)         | "Only 1 left to return"                              | Ask for what is left                                             |
| Second press, lost answer                                                                                                            | 409 `claim.item_already_claimed`, or `claim.quantity_exceeds_unclaimed` for a part | Error for a done thing                               | Read J3's list                                                   |
| A file, a service, or a membership line                                                                                              | 201                                                                                | —                                                    | The desk decides                                                 |
| No file; too large; wrong kind                                                                                                       | 400 `media.file_required`; 413 `media.file_too_large`; 415                         | —                                                    | —                                                                |
| Session ran out in the middle                                                                                                        | 401                                                                                | Sign-in                                              | Uploaded photos can still be cited: they are bound to the person |
| Another language                                                                                                                     | Reasons come with one name and a key                                               | English names unless the client has `nameKey`'s text | —                                                                |
| Delivered, then moved on by an own state that is not of the completed kind                                                           | 409 `claim.not_delivered`                                                          | "Not delivered" though it was                        | The instance's workflow                                          |

**What else changes.** `claim.raised` to the buyer in the order's language: by email, and by text where an operator switched its text route on (seeded off, #69), which is a phone-only buyer's one way to hear of it, `claim.raised.ops` to operators. The order's tracker shows it. The evidence is spent and private. A number from the series "claim". No audit row: the buyer's own act is the record.

**Order and time.** Two claims of one line at once are asked one after the other, under the order's row. The photos are attached after the commit. The deadline is of the raising, frozen: changing the reason's days later does not move it.

**Can it be taken back.** J4, while it is `raised`.

### J2. A buyer presses "Withdraw from the purchase"

**Where they are.** A delivered order, within the shop's withdrawal window.

1. `POST /me/orders/{id}/withdraw`, perhaps with a reason → 200 with the order, `withdrawal.deadline` and `withdrawal.notes`.
2. The page shows the notes.

**Result.** A claim under the reason with the key `withdrawal`, for every line in full. Its number is not in the answer.

**If, and else.** All of J1's refusals, with the claim's keys: too late 409 `claim.window_closed`, one line already claimed in full 409 for the whole, so a buyer who returned one shirt cannot withdraw from the rest this way (J1 does it). The reason switched off by an operator: 404 `claim.reason_not_found` on a legal right. The reason given no window: the deadline answered is now. Evidence switched on for it: 422, and this body cannot carry any: **dead end**. The three notes come from the message catalogue (`withdrawal.note_condition`, `withdrawal.note_packaging`, `withdrawal.note_rights`) in the order's language, worded for any shop (F-642).

**Can it be taken back.** Cancel the claim (J4).

### J3. A buyer follows their returns

1. `GET /me/orders/{id}/claims` → all claims of an order. `GET /me/returns/{id}` → one, without knowing the order.
2. The page shows state, items with their outcome, accepted quantity, why one was refused, what was refunded, when it was received and resolved, the evidence's ids (not its files).

**If, and else.** None: an empty list. Another's: 404 `claim.not_found` (or `order.not_found` for the list). State words come as a name and `stateNameKey`; the client translates. **What the inspector wrote** (`inspectedReason`, `condition`) is in the buyer's answer too: operators should know. `refundedMinor` may be more than was sent (return desk, 4). There is no list of all own returns across orders: the page goes order by order.

### J4. A buyer calls it off

1. `POST /me/returns/{id}/cancel` with `confirm: true`, perhaps a `note` → 200, `cancelled`.

**If, and else.** `confirm: false` → 422 `claim.cancel_must_confirm`. The parcel was received, or it is over, or a second press → 409 `claim.decisions_closed`. The desk received it in the same moment → 409 `claim.state_moved`. Another's → 404 `claim.not_found`. An instance whose cancelled state is named otherwise → 409 always: the key `cancelled` is looked for by name.

**What else changes.** Nobody is told: not the buyer, not the desk. An audit row `claim.moved` records the buyer as actor, the transition, both states and the note (F-520). The lines can be claimed again.

**Can it be taken back.** Raise a new one, while the window is open.

## Seen as a product

1. **Fixed (F-126):** claims are counted by quantity per line: a refused item, a rejected or cancelled claim counts nothing, so the rest of a line can be returned or asked again (`src/services/order/claim/claim.service.ts`).
2. **Fixed (F-127):** `claimEligibility` asks the order's state before answering for a reason without a window, and refuses a pending or unpaid order (`src/services/order/claim/claim.service.ts`).
3. **Fixed (F-642):** the withdrawal notes come from the message catalogue (`withdrawal.note_*`, en and fa) in the order's language and are worded for any shop (`src/services/order/order-cancel.service.ts`).
4. **A withdrawal's answer has no claim number**, and a claim without a deadline answers "now": `src/services/order/order-cancel.service.ts:175`.
5. Names of reasons are stored in one language with a key a client has to know.
6. No instruction, label or address for sending it back.
7. Guests have neither.
8. The buyer cannot look at their own evidence, nor add to a claim, nor answer the desk.
9. The page cannot ask "may this be returned, until when" without pressing: the check exists (`claimEligibility`) and is not answered.
10. A cancelled claim tells nobody; a parcel may be on its way.

## Operations told here

| Operation                              | Journey | Scenario document                                                                                              |
| -------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `GET /me/returns/reasons`              | J1      | [GET_me_returns_reasons.md](../../endpoints/scenarios/returns/GET_me_returns_reasons.md)                       |
| `POST /me/orders/{id}/claims/evidence` | J1      | [POST_me_orders_id_claims_evidence.md](../../endpoints/scenarios/returns/POST_me_orders_id_claims_evidence.md) |
| `POST /me/orders/{id}/claims`          | J1      | [POST_me_orders_id_claims.md](../../endpoints/scenarios/returns/POST_me_orders_id_claims.md)                   |
| `POST /me/orders/{id}/withdraw`        | J2      | [POST_me_orders_id_withdraw.md](../../endpoints/scenarios/orders/POST_me_orders_id_withdraw.md)                |
| `GET /me/orders/{id}/claims`           | J3      | [GET_me_orders_id_claims.md](../../endpoints/scenarios/returns/GET_me_orders_id_claims.md)                     |
| `GET /me/returns/{id}`                 | J3      | [GET_me_returns_id.md](../../endpoints/scenarios/returns/GET_me_returns_id.md)                                 |
| `POST /me/returns/{id}/cancel`         | J4      | [POST_me_returns_id_cancel.md](../../endpoints/scenarios/returns/POST_me_returns_id_cancel.md)                 |
