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
2. They open one → `GET /admin/claims/{id}` → the claim with its items; evidence as asset ids, opened through the media routes.

**If, and else.** No claims: empty. No `claims.list`: 403. An unknown state key: an empty list, not an error. Another organisation's id: 404 `claim.not_found`. `GET` does not say which moves are open: the panel knows the five by heart, or learns them from the 409's `allowed`. "Only mine" does not exist: nobody owns a claim.

**What else changes.** Nothing. A look every five minutes may already have told operators `claim.ageing`, once for each claim, state and threshold; the thresholds are on the states and are empty as shipped [src/services/order/claim/claim-sla.service.ts].

### J2. A customer calls, and the operator opens the return for them

1. On the order: `POST /admin/claims/` with `orderId`, `reasonKey`, `items`, `note` → 201. The rules are the customer's own, except that no evidence is asked.

**If, and else.** 404 `order.not_found`; 409 `claim.not_eligible` (a draft); the reason, window, line and quantity refusals of [asking](asking-for-a-return.md); no override for a late parcel: **dead end** unless the reason's days are changed for everybody. A guest's order: works, and the guest is told by email. The customer's claim in the same moment: one wins, 409.

**What else changes.** Audit `ClaimRaisedAtDesk`; `claim.raised` to the customer in the order's language; `claim.raised.ops` to operators.

### J3. The parcel arrives and is looked at

1. "Received" → `POST /admin/claims/{id}/transition` `{toStateKey: "received"}` → 200; the time is stamped; `claim.received` to the customer.
2. For each piece: `POST /admin/claims/{id}/inspect` with `claimItemId`, `inspectedReason` (1000), `damaged`, `condition` (200) → 200. May be repeated; each change is kept in the history.
3. For each piece: `POST /admin/claims/{id}/decide` with `claimItemId`, `outcome`, and `acceptedQty` (1 or more; all by default) or `rejectedReason` → 200.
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
2. The server: checks that every item is decided; **asks the gateway to refund** the accepted amount, at most what is left of the card part, under the order's lock; then in one transaction takes the claim from `inspected` (or refuses), moves stock, issues a credit note for the accepted lines, credits the store-credit share, stamps the time; then sends `claim.finalised` with the sum [src/services/order/claim/effects.ts].
3. 200 with the claim.

**Result.** Money on its way, the piece on a shelf or written off, a paper, a message.

**If, and else.**

| What is different                             | Answer                                                            | What the operator sees | What next                                                                          |
| --------------------------------------------- | ----------------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------- |
| An item has no decision                       | 422 `claim.item_undecided` naming the pieces                      | —                      | Decide                                                                             |
| Every item rejected                           | 200, refunds nothing; the message says "We have refunded 0.00"    | —                      | "Reject" is the right move; it is not forced                                       |
| The gateway refuses                           | Its error; nothing written; a failed attempt row                  | —                      | Again                                                                              |
| The gateway does not answer                   | 5xx; the amount stays claimed on the order                        | —                      | [Refund attempts, 11-order-desk](../11-order-desk/README.md) before pressing again |
| Pressed twice, or by two people               | The money may go twice, one 409                                   | —                      | Seen as a product, 1                                                               |
| The gateway was asked, the transaction failed | 5xx; refunded, still `inspected`                                  | —                      | Pressing again refunds again, up to what is left                                   |
| The order was refunded already                | 200, refunds nothing; the claim and the message name the full sum | —                      | Seen as a product, 4                                                               |
| The order was paid by transfer                | 200, "refunded"                                                   | —                      | A person sends it by hand; nothing lists what is owed but the attempt row          |
| Card and store credit together                | 200                                                               | —                      | Seen as a product, 2                                                               |
| Order unpaid                                  | 200, nothing at the gateway                                       | —                      | —                                                                                  |
| No invoice                                    | 200, a log line, no credit note                                   | —                      | —                                                                                  |
| The message fails                             | 200; logged                                                       | —                      | —                                                                                  |
| A claim on an order marked silent             | 200, no message                                                   | —                      | —                                                                                  |

**Reject.** `toStateKey: "rejected"` from `raised` or `inspected`: no reason is asked for by the move. The message carries the reasons of rejected items only, so from `raised` it says "We are not able to accept" and then nothing. Accepted items do not stop it. **Call off.** `cancelled` from `raised` with `confirm: true`, else 422 `claim.cancel_must_confirm`; no message.

**What else changes.** Stock movements `returned_in` or `written_off` with the claim as their document, the serial's state, reports, the credit note ([invoices](invoices.md)), the wallet, refund attempts, the buyer's tracker. No order event and no audit row says who finalised; decisions and inspections do have names.

**Order and time.** The refund is before the state on purpose, so stock never returns while the buyer is charged. The message says "a few working days".

**Can it be taken back.** Nothing here can: not a decision, not a move, not a refund.

## Seen as a product

1. **Two people finalising at once refund twice.** checked by reading. **Found:** `src/services/order/claim/claim-transition.service.ts:189-193` runs `pre.refund_claim` before the state is claimed at `:201`, and `src/services/order/claim/effects.ts:205` does not look whether this claim was refunded; the bound is only what is left of the order.
2. **A return on an order paid by card and store credit gives back too much.** checked. **Found:** `src/services/order/claim/effects.ts:209` asks the card for the whole accepted amount (up to the card part), and `:308` credits the store-credit share of the same amount as well. 100 paid 50/50, 60 returned: 50 and 30. It also ignores `wallet_refundable`, which the cancellation obeys.
3. **A damaged return is taken from stock a second time, and a good one may not become buyable.** checked by reading. **Found:** `src/services/order/claim/effects.ts:245` writes `-acceptedQty` for a piece whose sale already wrote -1 (`src/repositories/cart/reservation.repository.ts:268`); the good one gets +1 and nothing in this path moves the unit's `availability` from `sold` to `in_stock`, as a cancellation does (`:290`).
4. **What was refunded is a claim, not a fact.** checked. **Found:** `src/services/order/claim/effects.ts:351` writes the accepted amount as `refundedMinor` when nothing was refunded, on rejection and cancellation too; `:215` writes it even when less was paid; the message uses the same figure, divided by 100 whatever the currency (`:388`).
5. **The note of a move is accepted and thrown away, and who moved it is not written.** checked. **Found:** `src/models/claim/claim.schemas.ts` has `note`, `src/services/order/claim/claim-types.ts:91` carries it, nothing stores it; `src/services/order/claim/claim-transition.service.ts` writes no event and no audit row.
6. **Rejecting an unseen return tells the buyer no reason.** checked. **Found:** `src/services/order/claim/default-process.ts` `reject_from_raised` has no guard, and the message is built from rejected items.
7. `finalised` mails "to the method you paid with" for store credit and transfers alike.
8. Delivery is never refunded, though reasons carry a rule for it ([reasons](return-reasons.md)).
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
