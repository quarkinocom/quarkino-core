---
id: POST /admin/payments/transactions/{id}/confirm
auth: admin
feature: "—"
test: test/endpoint/admin/payments.test.ts
dependsOn:
  - GET /admin/payments/transactions
settings: []
i18n: error messages only
notes: "Settles an offline receipt and drives the order to paid through the same workflow the Stripe webhook uses. Idempotent. The order's event names the OPERATOR and an audit row is filed against the attempt (#987); a workflow that gates the settling move on a capability refuses an operator who lacks it, before the receipt is settled."
perf:
  notBenchable: "drives a workflow transition with effects; the number would measure the order engine"
---

# POST /admin/payments/transactions/{id}/confirm — scenarios

- **Auth:** admin · **Permission:** by the payment's kind: `orders.create` for an order's,
  `payments:review` for every other (M81 T81.8)
- **Depends on:** `GET /admin/payments/transactions`
- **Test:** `test/endpoint/admin/payments.test.ts`

## 🔴 AC2, and why a status assertion cannot see a double settlement

> Confirming a transaction drives its order to paid exactly once — a repeated confirm is idempotent
> and does not double-settle or re-fire notifications.

The order is `PAID` after the first call and `PAID` after the second **whether or not** the second
one settled it again. Reading the status twice proves nothing. What separates the two worlds is the
number of **transitions**, so the scenario compares the order's full event list before and after the
repeated call, and the notification count with it — because a second settle that wrote no event
could still have re-sent the customer's receipt.

The guard is two-part: `if (current.status === "CONFIRMED") return current;` short-circuits, and
`if (changed && …)` stops the order drive even if the settle were reached. Removing the first
reddens the scenario.

## 🔴 The operator was recorded as the system — #987, now closed

`driveOrderToPaid` transitioned with `{ kind: "system", reason }`, and neither the controller nor
the service recorded an audit entry, though `request.user.userId` was in scope and
`payment-link.controller.ts` — the same directory — audits its own writes.

`{ kind: "system" }` is truthful for the **webhook**, which shares this function and has no
operator. It was not truthful here, and it carried #930's consequence onto a second path: a system
actor skips `permitted()`'s `allowAdmin` and `requiredCapability` checks entirely.

The actor is now **`operator`** — a fourth kind, meaning _an automatic move a named person caused_.
Not `admin`, and that is the whole decision: `settle_payment` is seeded `allowAdmin: false` so that
no admin route may declare an order paid off a list, and an `admin` actor here would have forced
that flag open — re-opening by hand the door #930 shut on `PATCH /admin/orders/{id}/status`. What
`operator` does enforce is the transition's `requiredCapability`, which no caller of this endpoint
was ever asked for.

## 🔴 The refusal happens BEFORE the receipt is settled

This endpoint settles the **ledger** first and drives the **order** second. A 403 raised inside
`transitionOrder` would therefore leave a `CONFIRMED` receipt against an unpaid order — and the
idempotent `if (current.status === "CONFIRMED") return current` branch at the top means the retry
returns early and never reaches the drive. The order would be stranded _by_ the repair.

So the permission is asked by `assertMayDriveOrderToPaid` before anything is written, sharing
`permitted()` with the real check so the two cannot drift. Scenario 8 asserts the atomicity, not
just the status code: on a refusal the attempt is still `CLAIMED` and the order still `PENDING`.

## Scenarios

| #   | Class  | Scenario                                   | Expect                                                                     |
| --- | ------ | ------------------------------------------ | -------------------------------------------------------------------------- |
| 1   | 200    | confirm a claimed receipt                  | 200 `CONFIRMED`, and the order is `PAID`                                   |
| 2   | 200 🔴 | **AC2** — confirm twice                    | 200 again; the order's events and the notification count are **unchanged** |
| 3   | 200 🔴 | who settled it                             | the event's actor is `operator` + the admin's id; one audit row (#987)     |
| 4   | 409    | a terminal attempt                         | 409                                                                        |
| 5   | 404    | an unknown transaction                     | 404                                                                        |
| 6   | 403    | an admin without the capability            | 403                                                                        |
| 7   | 401    | no cookie                                  | 401                                                                        |
| 8   | 403 🔴 | a gated settling move, operator without it | 403, and the receipt is **still `CLAIMED`** (`settlement-actor.test.ts`)   |
| 9   | 200 🔴 | the same gated move, operator **with** it  | 200 — the gate separates rather than merely existing                       |

Scenarios 8 and 9 live in `test/integration/settlement-actor.test.ts`, with the control that the
gateway webhook still settles as `system` on an identical order: the default workflow puts no
`requiredCapability` on `settle_payment`, so a capability scenario written against the seeded graph
alone would be a gate with an empty refusal set.

## Which desk confirms which payment (M81 T81.8, AC7 and AC16)

Until 1.2.0 this route was the shop's and asked for `orders.create` whatever was paid for, so an
instance without a shop had nobody who could confirm a receipt, and a top-up an operator approved
was never credited. The payments module registers it now. The door admits a holder of
`payments:review` or of any kind's own permission; the decision is made per payment, by its kind:

| The payment's kind                  | Confirmed by                                |
| ----------------------------------- | ------------------------------------------- |
| declares a desk (`order`)           | that permission (`orders.create`), in reach |
| declares none (`wallet_deposit`, …) | `payments:review`                           |

Each is refused the other's with a 403 and nothing written. The confirmation is evidence of the
attempt's own amount, goes through the one `settle`, and tells the kind in the same transaction.

| #   | Class  | Scenario                                                               | Expect                                                                     | Test                                                        |
| --- | ------ | ---------------------------------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 10  | 200 🔴 | AC7: `payments:review` approves a claimed receipt of a module's record | `CONFIRMED`; the kind told once; the payer told; audited with the operator | `test/endpoint/payments/queue.test.ts`                      |
| 11  | 200    | the same approval again                                                | 200; nothing changes; the kind is not told twice                           | `test/endpoint/payments/queue.test.ts`                      |
| 12  | 200 🔴 | a payment whose kind nobody here declares                              | settled and flagged `payments.kind_undeclared`; never dropped              | `test/endpoint/payments/queue.test.ts`                      |
| 13  | 403 🔴 | AC16: `orders.create` without `payments:review`, on a top-up           | 403; the wallet is not credited                                            | `test/endpoint/admin/payment-review.test.ts`                |
| 14  | 403 🔴 | AC16: `payments:review` without `orders.create`, on an order's payment | 403; the order stays unpaid                                                | `test/endpoint/admin/payment-review.test.ts`                |
| 15  | 200    | the fulfilment system role, which confirmed every receipt before       | still confirms both                                                        | `test/endpoint/admin/payment-review.test.ts`                |
| 16  | 200 🔴 | AC13: a top-up's receipt approved                                      | the wallet is credited once; a second approval changes nothing             | `test/integration/offline-deposit-is-credited-once.test.ts` |

## Confirming a confirmed payment again finishes what failed (review P6)

A second confirm answers 200 and settles nothing, as it did. One thing it now does: where the
payment is `CONFIRMED` and marked `payments.follow_up_failed` (the order's move to paid threw after
the payment was written), it makes that move, once, and takes the mark off. A third press does
nothing. A payment that was refused (`FAILED`, `CANCELLED`) is still `409 payment.not_confirmable`:
an operator's confirmation reopens nothing. Held in `test/integration/payment-follow-up.test.ts`
and `test/integration/payment-settle-late.test.ts`.

## What a confirmation may settle, and where the order then points — #9 (F-102, F-169)

Both are held in `test/integration/payments-offline.test.ts`.

- **An outgoing attempt is refused (F-169):** `409 payment.outgoing_not_confirmable`, and the row
  stays `PENDING`. The desk confirms money that arrived; an `OUT` row is a refund on its way back and
  is settled by that refund's own answer. Confirming it recorded money leaving that nobody had sent.
  Whether an online gateway's attempt may be confirmed by hand is unchanged: `docs/payments.md`
  records it as the desk's override, and that half is the owner's decision.
- **The order names the attempt that paid it (F-102).** Every start mirrors its provider and
  reference onto the order, so a transfer started first and a card started after left the order
  naming the card. Confirming the transfer now writes the transfer's provider and reference, and a
  refund reaches it rather than a card nobody charged.

## Whose it is (#222)

A payment of another organisation, or of none (a wallet's top-up) for an operator of one organisation, is 404
`payment.transaction_not_found`, as an id that never was is, and nothing is written. Tests:
`test/endpoint/admin/payment-review.test.ts` and `test/endpoint/_meta/other-organisation-walk.test.ts`.

## An online payment is the gateway's to confirm (#338)

An open attempt of a gateway, with no receipt to judge, is 409 `payment.gateway_not_confirmed`: the
record would be paid with no money. The desk still confirms a receipt method's attempt, and one the
gateway spoke of and nothing settled (`payments.amount_mismatch`, `payments.apply_refused`). Held in
`test/endpoint/payments/gateways/before-live.test.ts`.

## An attempt the re-check closed with no answer

It is `FAILED` and marked `payments.recheck_unresolved`, and nothing could take it out of the queue:
confirming was 409 and rejecting did nothing. An operator's word still does not pay it (#338): what
they saw in the gateway's panel may be another payment. Confirming asks the gateway once more, and its
answer settles by the return's own rule. Held by `test/integration/payment-recheck.test.ts`.

| #   | Given / When                   | Then                                                                              | Class    |
| --- | ------------------------------ | --------------------------------------------------------------------------------- | -------- |
| U1  | 🔴 the gateway now says paid   | 200 `CONFIRMED`, the mark off, one credit, one audit row; again: 200, nothing new | happy    |
| U2  | 🔒 the gateway is still silent | 502 `payment_gateway.gateway_unavailable`; nothing changed                        | conflict |
| U3  | 🔴 the gateway says not paid   | 409 `payment.gateway_not_confirmed`; the mark off, the attempt still failed       | conflict |
| U4  | 🔴 `reject` instead, twice     | 200 twice; the mark off, one audit row                                            | happy    |
