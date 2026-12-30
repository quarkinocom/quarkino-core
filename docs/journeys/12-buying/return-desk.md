# The return desk

Operators work a queue: the parcel arrives, somebody looks at each piece, decides, and finishes. Finishing moves money, stock and paper.

## Who, and what must be true first

- `claims.list` reads; `claims.create` opens one for a customer; `claims.process` inspects, decides and asks for a move. Each move also asks for the **capability** `claims:manage`, which carries those permissions and a read of orders, so a role made of `claims.process` alone can decide and cannot move.
- Reach: the claim's order's organisation. Another's is 404.
- No switch: the queue stays when `checkout` is off.
- States and moves are rows seeded by the code; there is no screen to edit them ([screens](../../admin-panel/screens.md), gap D6). They are cached for 30 seconds.

## The map

```mermaid
flowchart TD
  Q["Queue, oldest first"] --> C["Claim"]
  P["Phone call"] -->|"opened at the desk"| C
  C -->|"raised"| R{"Goods here?"}
  R -->|"received"| I["Inspect and decide each item"]
  R -->|"reject unseen"| X["rejected"]
  R -->|"call off, confirmed"| K["cancelled"]
  I -->|"inspected"| D{"Every item decided?"}
  D -->|"no"| E["422, the items named"]
  E --> I
  D -->|"finalise"| M1["1. Refund at the gateway"]
  M1 --> M2["2. Stock, credit note, store credit, state: one transaction"]
  M2 --> M3["3. Message to the buyer"]
  D -->|"reject"| X
  M1 -->|"gateway refuses"| F["Nothing written"]
```

## Journeys

### J1. An operator opens the queue in the morning

1. `GET /admin/claims/` (`stateKey`, `reasonKey`, `minAgeDays`, `raisedAt` and `updatedAt` ranges, search in the claim's number and email, sort by raised, resolved or deadline; paged; oldest first).
2. They open one → `GET /admin/claims/{id}` → the claim with its items, the order's `currency` and `customerUserId` (null for a guest), the `customer` (`name` from the order's address, `email`, `phone`; in the list too, #349), and `refundIfAccepted`: what it would give back if accepted as it stands, split into pieces, delivery, payment and store credit (null once the claim is over); evidence as asset ids, opened through the media routes.

**If, and else.** No claims: empty. No `claims.list`: 403. An unknown state key: an empty list, not an error. Another organisation's id: 404 `claim.not_found`. `GET` does not say which moves are open: the panel knows the five by heart, or learns them from the 409's `allowed`. "Only mine" does not exist: nobody owns a claim.

**What else changes.** Nothing. A look every five minutes may already have told operators `claim.ageing`, once for each claim, state and threshold; the thresholds are on the states and are empty as shipped [src/services/order/claim/claim-sla.service.ts].

### J2. A customer calls, and the operator opens the return for them

1. On the order: `POST /admin/claims/` with `orderId`, `reasonKey`, `items`, `note` → 201. The rules are the customer's own, except that no evidence is asked.

**If, and else.** 404 `order.not_found`; 409 `claim.not_eligible` (a draft); the reason, window, line and quantity refusals of [asking](asking-for-a-return.md); no override for a late parcel: **dead end** unless the reason's days are changed for everybody. A guest's order: works, and the guest is told by email. The customer's claim in the same moment: one wins, 409.

**What else changes.** Audit `ClaimRaisedAtDesk`; `claim.raised` to the customer in the order's language; `claim.raised.ops` to operators.

### J3. The parcel arrives and is looked at

1. "Received" → `POST /admin/claims/{id}/transition` `{toStateKey: "received"}` → 200; the time is stamped; `claim.received` to the customer.
2. For each piece: `POST /admin/claims/{id}/inspect` with `claimItemId`, `inspectedReason` (1000), `damaged`, `condition` (200) → 200. May be repeated; each change is kept in the history.
3. For each piece: `POST /admin/claims/{id}/decide` with `claimItemId`, `outcome`, and `acceptedQty` (1 or more; all by default) or `rejectedReason` → 200. `decide` and `transition` take an optional `Idempotency-Key`: a repeat with the same key answers the first answer.
4. "Inspection complete" → `transition` `{toStateKey: "inspected"}`. Steps 2 and 3 may come after it as well.

**If, and else.**

| What is different                                           | Answer                                                      | What the operator sees      | What next                                         |
| ----------------------------------------------------------- | ----------------------------------------------------------- | --------------------------- | ------------------------------------------------- |
| Inspect or decide before it is received, or when it is over | 409 `claim.decisions_closed` with `state`                   | —                           | Receive first                                     |
| Not an item of this claim                                   | 404 `claim.item_not_found`                                  | —                           | Reload                                            |
| Decided already: second press, a colleague                  | 409 `claim.item_already_decided` with the title and outcome | Who won is not said         | **Dead end**: a wrong decision cannot be changed  |
| Rejecting without a reason                                  | 422 `claim.rejection_reason_required`                       | Error at the field          | Write: the customer reads it                      |
| `acceptedQty` above what was asked                          | 200, cut to it                                              | A smaller number than typed | —                                                 |
| `acceptedQty: 0`                                            | 400 at the schema                                           | —                           | Reject instead                                    |
| A part accepted                                             | 200; the rest has no outcome of its own and no reason       | —                           | Write it in the inspection                        |
| Wrong move for this state                                   | 409 `claim.invalid_transition` with `from`, `to`, `allowed` | —                           | One of the allowed                                |
| A colleague moved it first                                  | 409 `claim.state_moved`                                     | —                           | Reload                                            |
| `claims.process` without the capability                     | 403 `claim.transition_capability_required`                  | —                           | The role                                          |
| A state taken away from the workflow                        | 409 `claim.state_retired`                                   | —                           | **Dead end**: no screen                           |
| A move naming an effect no module has                       | 500                                                         | —                           | Developer                                         |
| Received by mistake                                         | No way back, and no `received` → `rejected` or `cancelled`  | —                           | Must be carried to `inspected` and rejected there |
| Not this organisation's                                     | 404 `claim.not_found`                                       | —                           | —                                                 |

### J4. The operator finishes it

1. "Finalise" → `transition` `{toStateKey: "finalised"}`, perhaps `notifyUser: false` and a `note`.
2. The server: checks that every item is decided; **asks the gateway to refund** the card's share of the accepted amount (split with store credit in the order's proportion), keyed by the claim, under the order's lock, with the delivery fee once per order when the reason says `refundsShipping`; then in one transaction takes the claim from `inspected` (or refuses), moves stock, issues a credit note for the accepted lines, credits the store-credit share where `wallet_refundable` allows, revokes the download rights and ends the memberships that only the returned lines granted, records as `refundedMinor` what moved, stamps the time; then sends `claim.finalised` with that sum [src/services/order/claim/effects.ts].
3. 200 with the claim.

**Result.** Money on its way, the piece on a shelf or written off, a paper, a message.

**If, and else.**

| What is different                                                    | Answer                                                                                                                                       | What the operator sees | What next                                                                                               |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------- |
| An item has no decision                                              | 422 `claim.item_undecided` naming the pieces                                                                                                 | —                      | Decide                                                                                                  |
| Every item rejected                                                  | 200, refunds nothing; `refundedMinor` 0, and the message says so                                                                             | —                      | "Reject" is the right move; it is not forced                                                            |
| The gateway refuses                                                  | Its error; nothing written; a failed attempt row                                                                                             | —                      | Again                                                                                                   |
| The gateway does not answer                                          | 5xx; the amount stays claimed on the order                                                                                                   | —                      | [Refund attempts, 11-order-desk](../11-order-desk/README.md) before pressing again                      |
| Pressed twice, or by two people                                      | The refund is keyed by the claim: a paid one is answered from, one still at the gateway is 409 `refund_resolution.attempt_in_flight` (F-096) | —                      | Wait, then read the claim                                                                               |
| The gateway was asked, the transaction failed                        | 5xx; refunded, still `inspected`                                                                                                             | —                      | Pressing again answers from the first refund and does not pay again                                     |
| The order was refunded already                                       | 200, refunds nothing; `refundedMinor` 0 and the message names 0 (F-098)                                                                      | —                      | —                                                                                                       |
| The order was paid by transfer, or at a gateway with no refund (#79) | 200; the order's event `refund_due` and `moneyByHand.dueCents` say how much                                                                  | —                      | A person sends it and [records it](../11-order-desk/refunds.md#j3-money-received-by-hand-is-given-back) |
| Card and store credit together                                       | 200; one split in the order's proportion, each part back where it came from (F-097)                                                          | —                      | —                                                                                                       |
| Order unpaid                                                         | 200, nothing at the gateway, `refundedMinor` 0                                                                                               | —                      | —                                                                                                       |
| A repeat with the same `Idempotency-Key`                             | The first answer, `Idempotent-Replayed: true`; nothing written                                                                               | —                      | —                                                                                                       |
| No invoice                                                           | 200, a log line, no credit note                                                                                                              | —                      | —                                                                                                       |
| The message fails                                                    | 200; logged                                                                                                                                  | —                      | —                                                                                                       |
| A claim on an order marked silent                                    | 200, no message                                                                                                                              | —                      | —                                                                                                       |

**Reject.** `toStateKey: "rejected"` from `raised` or `inspected` needs a reason: the move's `note`, or a rejected item that carries one; otherwise 422 `claim.move_rejection_reason_required` (F-521). The customer's message leads with the note. Accepted items do not stop it. A shop that edited its own rejection moves adds the guard `guard.rejection_reason_given` to them. **Call off.** `cancelled` from `raised` with `confirm: true`, else 422 `claim.cancel_must_confirm`; no message.

**What else changes.** Stock movements: a good piece `returned_in` and back on the shelf, a damaged one `returned_in` then `written_off` (F-095), with the claim as their document; the serial's state, reports, the credit note ([invoices](invoices.md)), the wallet, refund attempts, the buyer's tracker, the returned lines' download rights and memberships. Every move writes an audit row `claim.moved` with the actor, the transition, both states and the note (F-520). No order event says who finalised.

**Order and time.** The refund is before the state on purpose, so stock never returns while the buyer is charged. The message says "a few working days".

**Can it be taken back.** Nothing here can: not a decision, not a move, not a refund.

## Seen as a product

1. **Fixed (F-096):** `pre.refund_claim` refunds under the key `refund:claim:<id>`, so a second finalisation or a retry answers from the first refund instead of paying again (`src/services/order/claim/effects.ts`).
2. **Fixed (F-097):** `pre.refund_claim` asks the card only for its share of the split (`claimRefundSplit`), and the store-credit share goes back through `effect.refund_claim_to_wallet` (`src/services/order/claim/effects.ts`).
3. **Fixed (F-095):** `effect.restock_accepted` always writes the return in, then writes a damaged piece off, and returns a good one to the shelf with `returnUnitToShelf` (`src/services/order/claim/effects.ts`).
4. **Fixed (F-098):** `refundedMinor` is what the card refund allocated plus what the wallet was credited, 0 where nothing moved, and the message uses it in the currency's own decimals (`src/services/order/claim/effects.ts`).
5. **Fixed (F-520):** every move writes an audit row `claim.moved` with the actor, the transition, both states and the note (`src/services/order/claim/claim-transition.service.ts` `transitionClaim`).
6. **Fixed (F-521):** `reject_from_raised` and the rejection from `inspected` carry `guard.rejection_reason_given`, and the message leads with the note (`src/services/order/claim/default-process.ts`, `effects.ts`).
7. `finalised` mails "to the method you paid with" for store credit and transfers alike.
8. Delivery is refunded with the first claim that gives anything back, once per order, when the reason says `refundsShipping` ([reasons](return-reasons.md)).
9. No "undo" for a decision before finalising.
10. An exchange (send another) does not exist; a replacement is a new order.
11. The claim's answer should list the moves this operator may make: `availableClaimTransitions` exists.
12. No label, no instruction to the buyer between raised and received.

## Operations told here

| Operation                            | Journey | Scenario document                                                                                               |
| ------------------------------------ | ------- | --------------------------------------------------------------------------------------------------------------- |
| `GET /admin/claims/`                 | J1      | [GET_admin_claims.md](../../endpoints/scenarios/admin-claims/GET_admin_claims.md)                               |
| `GET /admin/claims/{id}`             | J1      | [GET_admin_claims_id.md](../../endpoints/scenarios/admin-claims/GET_admin_claims_id.md)                         |
| `POST /admin/claims/`                | J2      | [POST_admin_claims.md](../../endpoints/scenarios/admin-claims/POST_admin_claims.md)                             |
| `POST /admin/claims/{id}/inspect`    | J3      | [POST_admin_claims_id_inspect.md](../../endpoints/scenarios/admin-claims/POST_admin_claims_id_inspect.md)       |
| `POST /admin/claims/{id}/decide`     | J3      | [POST_admin_claims_id_decide.md](../../endpoints/scenarios/admin-claims/POST_admin_claims_id_decide.md)         |
| `POST /admin/claims/{id}/transition` | J3, J4  | [POST_admin_claims_id_transition.md](../../endpoints/scenarios/admin-claims/POST_admin_claims_id_transition.md) |
