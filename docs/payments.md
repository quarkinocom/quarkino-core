# Payments — the provider seam (M29 T29.24)

Quarkino Core is **not tied to one payment gateway**. Taking money goes through a
`PaymentProvider` chosen from a registry, exactly like the shipping-carrier
seam (T29.23) and the notification-provider registry. Stripe is the first
provider; PayPal, a domestic bank, or an offline bank-transfer path is a new
provider file plus one `register` call — nothing in checkout, the order effects,
or the admin surface changes.

The design is modelled on Quark's `Payment`/`Transaction` module: a gateway
contract, a gateway-agnostic transaction ledger, and event/webhook decoupling.

## Where it lives: the `payments` module (M81 T81.7, T81.8)

Payments are a module of their own, `payments`, that depends on `wallet` and on
nothing else, so an instance that is not a shop can take one
(`QUARKINO_MODULES=wallet,payments`). `commerce` depends on it and brings it.

- **Its own**: the schema (`prisma/schema/payments/`, the gateway webhook's
  dedupe table included), the repositories (`src/repositories/payments/`), the
  providers and their slot (`paymentProviders`), the payment methods under
  `/admin/payments`, the operator's queue (`/admin/payments/transactions`), the
  payer's routes (`/payments`, `/me/payments`), both gateway webhooks
  (`/webhooks/payment/:providerKey` and `/webhooks/stripe`), the one settlement
  (`services/payments/payment-settlement.service.ts`), the registry of payable
  kinds, the `wallet_deposit` kind, the capability `payments:review`, the
  feature `payments`, the `payments_default_provider` setting and the
  `payment.*`, `payments.*` and `payment_gateway.*` messages.
- **The shop's**: everything that is about an ORDER. The `order` payable kind
  (`services/order/order-payable-kind.ts`), the checkout's own routes for
  starting a card payment and an offline claim (which call `paymentsApi`), the
  payment link, the redirect gateway's return for an order
  (`/checkout/return/:providerKey`), a payment an operator records
  (`services/order/order-payment-record.service.ts`), refunds and mandates.
- **The public entry**: another module reaches payments through
  `src/modules/payments/public/` and nowhere else, and no file of the payments
  module imports an order; `deps:check` holds both.

## What a payment is for: payable kinds (M81 T81.8, D81.5)

A payment is FOR a record of some module: an order, a wallet top-up, a
project's invoice. Payments know that record by two strings on the attempt,
`relatedType` (the kind's key) and `relatedId`, and by nothing else. The module
that owns the record declares a **payable kind**, and that is all it takes for
the record to be paid for through any provider, with a receipt an operator
confirms, or through a confirmation another party relays.

```ts
import { definePayableKind } from "../payments/public/index.js";

export const invoiceKind = definePayableKind({
  key: "billing_invoice", // <unit>_<record>; stored on every attempt
  label: "An invoice",
  // What is owed NOW, read from the record. Null: no such record, or nothing owed.
  describe: async (id) => {
    const invoice = await findUnpaidInvoice(id);
    return (
      invoice && {
        amountMinor: invoice.amountMinor,
        currencyCode: invoice.currencyCode,
        userId: invoice.userId,
        organizationId: invoice.organizationId,
        description: `Invoice ${invoice.number}`,
        expiresAt: invoice.dueAt,
      }
    );
  },
  // Whose record it is, paid or not. Null: the instance's.
  organizationOf: async (id) => (await findInvoice(id))?.organizationId ?? null,
  mayPay: async (id, actor) => (await ownerOf(id)) === actor.userId,
  onConfirmed: (tx, id, payment) => markInvoicePaid(tx, id, payment.transactionId),
  onClosed: (tx, id, outcome) => noteInvoiceAttemptClosed(tx, id, outcome.status),
});
```

and in the module's manifest, with `dependsOn: ["payments"]`:

```ts
contributes: {
  strategies: [invoiceKind];
}
```

The slot is the strategy slot `payments.payable.kind`
(`src/modules/payments/public/payables.ts`), experimental since 2.0.0, held by
`test/contract/payable-kinds.test.ts`. `wallet_deposit` is the payments module's
own kind and `order` is the shop's; an instance without `commerce` has no
`order` kind.

### What a kind owes

| Member                              | What it owes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `describe(id)`                      | The amount owed NOW, never a stored quote: it is read at every start, and the client sends no amount. Null when the record is gone or owes nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `organizationOf(id)`                | The organisation the record belongs to, whatever state it is in, or null for the instance's. It is written on every payment for the record when the payment is made, and decides whose operators see and settle it and whose storefront the payer returns to (#222).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `mayPay(id, actor)`                 | Whether this caller may pay. A refusal is answered as 404, the same as a record that does not exist.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `onConfirmed(tx, id, payment)`      | Runs **inside the settlement's database transaction**: the attempt's status and the module's own rows are written together or not at all. Use `tx` for every write. Write the module's own rows and nothing else (the attempt's row is locked while it runs). Idempotent by `payment.transactionId`. `payment.providerRef` is the gateway's reference for the attempt that paid, which a record that keeps it for its refund mirrors (an order does, in `afterConfirmed`, #9: F-102). No network call, no message to a person. **It answers where it did not apply the money**: `{ applied: false, reason }` for a record another payment has paid, or that is gone or past paying, and never a quiet return (see "Money that arrived is never dropped"). It may be told of money for a record that was closed. |
| `onClosed(tx, id, outcome)`         | The same, for an attempt that ended without money: `FAILED` (declined, or refused by an operator, with `reason`) or `CANCELLED`. The record is usually still owed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `returnUrl?(id, status)`            | Where a browser back from a gateway is sent. Absent or null: `/payments/result` on the storefront.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `onStarted?(id, attempt)`           | The gateway took the attempt and named it; for a record that keeps the gateway's reference, or the method it is paid through (`attempt.methodKey`: the method the payer chose, or the provider's key).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `afterConfirmed?`, `afterClosed?`   | What cannot run inside a transaction: a workflow with transactions of its own, a message. Called once, after the commit, by the caller that moved the status. A process that dies in between leaves it uncalled, so only what can be repaired by hand belongs here. An order's workflow runs here. `afterConfirmed` is not called where `onConfirmed` answered `applied: false`, and may answer it itself (an order found already paid).                                                                                                                                                                                                                                                                                                                                                                        |
| `onDeclined?(id, decline, context)` | A gateway refused one try and the attempt is **still open** (a declined card on a payment the payer may pay again). For a record that keeps a history. Outside any transaction; it closes nothing, and `onClosed` is not called.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `tellsPayerOfConfirmation?`         | True where the kind tells the payer itself that the money arrived, so payments do not say it twice.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `review?`                           | A desk of the kind's own: the permission that confirms and refuses its payments in place of `payments:review`, and whether a record is within an operator's organisations. See the queue below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

`payment.late` is true when the money arrived after `expiresAt`. The attempt is
confirmed all the same, because the money is here; what it buys now is the
kind's decision.

A payment whose kind no enabled module declares (its module was switched off
after the payment started) is still settled: the money is recorded, the attempt
is flagged `payments.kind_undeclared` in `opsFlag`, and an error is logged.
Money is never dropped because nobody was there to be told.

## One settlement, and what it compares (D81.6)

`settle` in `payment-settlement.service.ts` is the only writer of a terminal
status (`test/unit/payment-terminal-writer.test.ts`). Every path ends there:

| Path                                              | The evidence it brings                        |
| ------------------------------------------------- | --------------------------------------------- |
| a gateway webhook (`/webhooks/payment/…`, Stripe) | the amount and currency the gateway reported  |
| a browser's return (`/payments/return/…`)         | what the gateway's own verification answered  |
| an operator at the queue                          | the attempt's own amount, which they approved |
| a module's relay (`paymentsApi.confirmByRelay`)   | the amount and currency the other party named |

A confirmation is settled only when its amount and currency are the attempt's.
Another amount, another currency, or **no amount at all** is refused: the
attempt keeps its status, is flagged `payments.amount_mismatch`, and ops is
told once (`payments.amount_mismatch`). Nothing is credited and no kind is
told.

The status is written by a conditional update (`WHERE status IN (PENDING,
CLAIMED)`, and for a gateway's confirmation also `FAILED` and `CANCELLED`, see
below) in the same transaction as the kind's `onConfirmed`, so two
confirmations of one attempt, however they interleave, tell the kind once
(`test/integration/payment-settle-once.test.ts`).

### Money that arrived is never dropped (the review of M81)

A confirmation is somebody saying the money is here. It ends in one of two
ways, and never in silence: **what it paid for is told, or the attempt is
marked for an operator (`opsFlag`) and the operators are told.** There is no
third outcome in `settle`, and a kind is held to the same rule: it applies the
payment or answers that it did not.

#### Which evidence moves which attempt

| The attempt is        | A gateway's or a relay's confirmation | An operator's confirmation |
| --------------------- | ------------------------------------- | -------------------------- |
| `PENDING`, `CLAIMED`  | confirms                              | confirms                   |
| `FAILED`, `CANCELLED` | **confirms**                          | refused, `409`             |
| `CONFIRMED`           | nothing: the same news twice          | nothing                    |

An operator confirms money that ARRIVED: an outgoing (`OUT`) attempt is refused
`409 payment.outgoing_not_confirmable` whatever its status (#9: F-169). Whether
an online gateway's attempt may be confirmed by hand is the desk's override
above, and unchanged.

The amount and the currency are compared first in every row, so a closed
attempt is reopened only by a confirmation for exactly what it asked. There is
no `EXPIRED` status: an attempt nobody paid stays `PENDING` until something
closes it, and a late confirmation of a `PENDING` attempt was always settled
(`payment.late` tells the kind its record had expired).

**Why a gateway's word reopens a closed attempt.** It is a report of a fact
outside this system: the gateway holds the money. Nothing that closed the
attempt here makes that untrue. The payer pressed cancel and paid in the other
tab; the return was read before they had paid, and closed it; a gateway said
`failed` and then `paid`; an operator refused an attempt the bank then
confirmed. Leaving the row closed leaves the money at the gateway with nothing
to show for it. **Why an operator's does not.** An operator's confirmation is a
decision about a receipt, and a refusal is that decision already made: one
operator does not overturn another's by pressing the other button. The payer
is asked to pay again, which opens a new attempt. A relay
(`paymentsApi.confirmByRelay`) is a gateway's word carried by a module, and is
held to what a gateway's is. The attempt keeps `failedAt` or `cancelledAt`
beside `confirmedAt`: it was closed, and then it was paid.

The kind of a reopened attempt was told `onClosed` and is now told
`onConfirmed`. A wallet top-up that was closed with its payment is credited;
an order that was released is driven to paid.

#### A record that cannot take the money

The money can arrive for a record that no longer wants it: both attempts of
one record were paid, an order was cancelled while the payer was at the
gateway, the record is gone. The kind says so (`{ applied: false, reason }`
from `onConfirmed` or `afterConfirmed`) and the settlement then:

- leaves the attempt `CONFIRMED`, because the gateway holds the money;
- marks it `payments.not_applied`, and tells the operators once
  (`payments.needs_review`, with the reason);
- drives nothing further, and does not tell the payer it was confirmed;
- answers its caller `unapplied` with the reason. A browser's return is sent
  to the failure page, never to "paid"; a relaying module is told
  `applied: false`.

One record is one application: a wallet top-up with two paid attempts is
credited once, by the conditional write that marks the deposit paid, and the
second payment is the one that is marked. `wallet_deposit` also closes a
deposit only with its **last** open attempt: an attempt that ends does not fail
a deposit another attempt may still pay.

#### A record that refuses the money (review P4)

A kind's `onConfirmed` can also THROW, and the confirmation is then rolled back
with it: the status and the kind's rows are one transaction. What the
settlement does next depends on what was thrown.

- **A refusal**: an error the application raised on purpose (an `AppError`
  answered with a 4xx). The wallet's ledger refusing a credit that would take
  the balance past its ceiling is one; the deposit fitted when it was opened and
  does not when the money arrives. It will be thrown again for the same
  confirmation until something about the record changes, so outside the
  rolled-back transaction the attempt is marked `payments.apply_refused` and the
  operators are told (`payments.needs_review`, with the rule's key). The attempt
  keeps its status, as for a mismatch: the payment is recorded as received and
  not applied.
- **A fault**: anything else (the database went away, a deadlock, a defect).
  Not marked: the next delivery is expected to pass, and it reaches the log as
  every 500 does.

Either way the error goes on to the caller, and is not swallowed: a webhook
answers the gateway with the error's status, so **the gateway delivers again**,
and each delivery puts the same confirmation to `settle` again. It applies once
the cause is gone, and the mark comes off; until then it is refused again and
nobody is told a second time. A relayed notice is retried by its module the
same way. The one caller that does not pass the refusal on is the browser's
return: a person is sent to the failure page (`status=failed`), and coming back
tries again.

#### What follows a confirmation, when it fails (review P6)

A kind's `afterConfirmed` runs after the settlement's transaction has
committed: an order's workflow has transactions of its own and cannot run
inside it. So it can throw with the attempt already `CONFIRMED`. Traced before
this rule: the gateway's redelivery reached `settle`, the conditional write
matched nothing, and `settle` returned without calling the kind again, so the
order stayed unpaid for good (before T81.8 the Stripe handler read the order's
status on every delivery and drove it then). Now:

- the throw marks the attempt `payments.follow_up_failed`, tells the operators,
  and goes on to the caller, so the gateway is answered with the failure and
  delivers again;
- the next delivery of the same confirmation (or an operator confirming the
  `CONFIRMED` attempt again, which answers 200 as it did) takes the mark off and
  calls `afterConfirmed` again, with `context.redelivered`. Taking the mark off
  is a conditional write, so of several deliveries arriving together one drives;
- an `afterConfirmed` therefore looks at the record and does what is still
  owed: `driveOrderToPaid` is idempotent on the order's payment status;
- a delivery that arrives with no mark calls nothing, as before: the first
  turn is done, or still running, and a second drive beside it is #884.

Not held: a process that dies between the commit and `afterConfirmed` writes
no mark, so nothing finds the order. That gap is older than this rule; an
operator records the payment for the order at the desk.

#### One charge pays one attempt (review P3)

Some gateways name the CHARGE apart from the attempt: a messenger's paid
notice carries `telegram_payment_charge_id`, and where the messenger can be
asked (Bale's `inquireTransaction`) it is asked about that id. Its answer says
the charge is paid and for how much, and nothing of which invoice it paid, so
one real charge could be presented for every open attempt of the same amount.

A confirmation may therefore carry `chargeId` (`ConfirmationEvidence.chargeId`,
`confirmByRelay({ …, chargeId })`). It is written to
`PaymentTransaction.providerChargeId` in the write that confirms the attempt,
and `(providerKey, providerChargeId)` is unique. A confirmation naming a charge
that another attempt holds loses at that index: nothing is settled, the kind is
told nothing, the attempt keeps its status and is marked
`payments.charge_reused`, and the operators are told once. It is the index
that decides, so one charge presented for two attempts at the same moment pays
one. The same charge for the same attempt again is the same news; a different
charge for an attempt already confirmed by one is marked
`payments.second_charge`.

`bankRef` is not that column: it also holds what a payer typed on a receipt
and an operator's reason for refusing one. A gateway whose reference IS the
charge (a Stripe PaymentIntent, a redirect gateway's authority) needs no
`chargeId`: `providerRef` is already unique.

What is not held: two payments of one ORDER confirmed in the same instant both
find it unpaid and both drive its workflow, and which is let through is the
workflow's to decide. One after the other is answered as above.

#### The marks, and what an operator does with each

`opsFlag` is one of these; `GET /admin/payments/transactions?opsFlag=…` lists
the attempts that carry it.

| `opsFlag`                     | The attempt is                                                             | What happened                                                                                                                                   | What the operator does                                                                                                                                                                                                                        |
| ----------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payments.amount_mismatch`    | as it was, or `FAILED` for a redirecting gateway's own verification (#338) | a confirmation named another amount or currency, or none                                                                                        | checks the gateway's record; an attempt still open can be confirmed at the queue if the money for the right amount is there; otherwise returns what was taken. A second alert (`payments.needs_review`) says the gateway did not give it back |
| `payments.kind_undeclared`    | settled                                                                    | the module that declares what it paid for is not composed                                                                                       | composes the module again, or returns the money: nothing was told                                                                                                                                                                             |
| `payments.not_applied`        | `CONFIRMED`                                                                | the money arrived and the record did not take it; the alert's `reason` says why                                                                 | a second payment of a paid record is returned at the gateway; money for a record that should still take it is applied by hand (a wallet adjustment, a recorded payment)                                                                       |
| `payments.apply_refused`      | as it was                                                                  | the money arrived and the record's own rule refused it (the wallet's ceiling); the alert's `reason` names the rule                              | removes the cause (the person spends) and lets the gateway deliver again or confirms the attempt at the queue; or returns the money. The mark comes off when a confirmation is applied                                                        |
| `payments.follow_up_failed`   | `CONFIRMED`                                                                | what follows the confirmation outside its transaction threw (an order's drive to paid): the money is recorded and the record may not have moved | waits for the gateway's next delivery, which tries again and takes the mark off, or presses confirm on the attempt at the queue, which does the same at once                                                                                  |
| `payments.charge_reused`      | as it was                                                                  | a confirmation named a gateway's charge that had already paid another attempt; nothing was settled                                              | treats it as a forged or repeated notice until the gateway's own record shows a separate charge for this attempt; never confirms it on the notice alone                                                                                       |
| `payments.second_charge`      | `CONFIRMED`                                                                | the gateway reported a second, different charge for an attempt a charge had already paid                                                        | returns the second charge at the gateway: it has no attempt of its own and bought nothing                                                                                                                                                     |
| `payments.recheck_unresolved` | `FAILED`                                                                   | the scheduled re-check (#174) asked until the attempt's window ended and the gateway never answered, or said the payer was still at the bank    | presses confirm at the queue, which asks the gateway once more and settles by its answer; or looks the payment up in the gateway's panel and rejects the attempt, which takes the mark off. The operator's word alone never confirms it       |
| `payments.disputed`           | `CONFIRMED`                                                                | the payer disputed the charge with their bank (`charge.dispute.created`, #338)                                                                  | answers the dispute at the gateway before its deadline; the mark comes off when it is won                                                                                                                                                     |
| `payments.dispute_lost`       | `CONFIRMED`                                                                | the dispute was decided for the payer                                                                                                           | decides what becomes of what the payment bought: nothing was taken back                                                                                                                                                                       |

### A decline is not an ending (review P1)

A gateway that keeps a payment open after a refused try has not ended the
attempt, and the settlement is not told it has. Stripe is the case: a
PaymentIntent survives a declined card (it returns to
`requires_payment_method`), the payer pays it with another card, and the
`payment_intent.succeeded` that follows names the same attempt. So:

| Stripe says                     | What happens                                                                                                                                                            |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payment_intent.payment_failed` | `recordDecline`: the attempt **stays open**, the log says so with Stripe's decline code, and the kind's `onDeclined` is told (an order writes a `payment_failed` event) |
| `payment_intent.succeeded`      | `settle(…, "CONFIRMED")`, compared with the attempt's amount                                                                                                            |
| `payment_intent.canceled`       | `settle(…, "CANCELLED")`: a cancelled intent can never be paid, so this is what closes the attempt and releases what it was for                                         |

Between T81.8 and this rule a decline settled the attempt `FAILED`, and the
confirmation after it moved nothing: the card was charged and the order stayed
unpaid. The Stripe endpoint must be subscribed to `payment_intent.canceled`
(`docs/upgrade-notes/stripe-decline-leaves-a-payment-open.md`). A gateway whose
refusal IS the end of the payment (a redirect gateway's failed return, the
generic webhook's `failed`) still closes the attempt.

One thing a gateway says fits no attempt: an event naming a payment the ledger
never recorded, or a refund the gateway made itself. Those go to the
decoratable call `payments.gateway.unrecorded`
(`src/modules/payments/public/points.ts`); payments answer that nobody takes
them and the shop answers for an order it finds by the gateway's reference.
For a refund the event carries the charge's refunded total so far
(`amountMinor`), and the shop moves the order to refunded only when the card's
part is back in full; a part is recorded on the order (#9: F-103). A
confirmation on that path is compared too, with what the ORDER still owes: on
a difference the shop calls `refuseUnrecordedConfirmation`, which records an
open attempt for what the order owes under the gateway's reference and puts the
confirmation to `settle`, so it is refused, marked and reported like any other.

The one terminal write outside `settle` is a payment an operator records by
hand for an order (`services/order/order-payment-record.service.ts`): it is its
own authority, under a capability of its own, with no gateway's word to
compare.

## The contract for another module (`paymentsApi`, experimental since 2.0.0)

Exported from `src/modules/payments/public/`. A module that depends on
`payments` declares its kind and calls this, and nothing else under payments:

| Call                                                                                 | What it does                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listMethods({ currencyCode, payableKind? })`                                        | The enabled methods that can take the currency.                                                                                                                                                                                                                                                                                                    |
| `start({ payable, methodKey, actor, idempotencyKey? })`                              | One attempt for what the record owes now. Answers a `PaymentSession` whose `next` says what the client does: `redirect`, `client_secret`, `offline` or `relay`.                                                                                                                                                                                    |
| `submitReceipt(transactionId, receipt, actor)`                                       | The payer's proof of an offline payment: `PENDING` to `CLAIMED`, once, and the desk is told.                                                                                                                                                                                                                                                       |
| `confirmByRelay({ providerKey, providerRef, amountMinor, currencyCode, chargeId? })` | For a provider whose confirmation reaches the module and not a webhook of ours (a messenger's invoice). Compared and settled like every other. `chargeId` is the other party's own id of the charge: one charge confirms one attempt. Answers `{ found, changed, mismatch, applied, unapplied }`: `applied` is what the module may tell the payer. |
| `find(transactionId, actor)`                                                         | One of the actor's own payments, or null.                                                                                                                                                                                                                                                                                                          |

How an attempt ends reaches the module through its kind, never as a return
value. `start` throws 404 `payments.payable_not_found`, 410
`payments.payable_expired`, 422 `payments.method_unavailable` and
`payments.currency_not_supported`, 409 `payments.already_paid` and
`payments.attempt_closed`.

It is `experimental`: a release may change it with an upgrade note, until a
second product has been built on it. `paymentsApi` has no row in the
extension-point catalogue, because the catalogue has no row kind for an API
object (`walletApi` has none for the same reason); the strategy slot and the
decoratable call beside it have theirs.

## The payer's routes (feature `payments`)

Behind the feature `payments`, which ships **off** (as `wallet` does) and gates
only these routes, all eight marked `x-stability: experimental`; the webhooks, the methods' admin and the queue are there
whatever it says.

| Route                                      | What it is                                                         |
| ------------------------------------------ | ------------------------------------------------------------------ |
| `GET /payments/methods`                    | the methods a payer may choose among; no credential                |
| `POST /me/payments`                        | start: `{ payable: { kind, id }, methodKey }`, and never an amount |
| `GET /me/payments`, `GET /me/payments/:id` | the person's own payments, by cursor                               |
| `POST /me/payments/:id/receipt/upload`     | a receipt's bytes: stored private, bound to this payment           |
| `POST /me/payments/:id/receipt`            | the claim: `{ reference?, receiptAssetId? }`                       |
| `POST /me/payments/:id/cancel`             | withdraw an attempt that has not settled                           |
| `GET /payments/return/:providerKey`        | the browser back from a redirect gateway; a 303 to the kind's page |

Their scenarios are under `docs/endpoints/scenarios/payments/`.

## The operator's queue and `payments:review`

`/admin/payments/transactions` (list, confirm, reject, and the receipt's file)
is registered by the payments module. Who may act is decided **per payment, by
its kind**:

- a kind that declares `review` is confirmed and refused by a holder of that
  permission, within their organisations. The shop's `order` kind names
  `orders.create` (and `orders.list` to read), which is what the route asked
  for before 2.0.0;
- every other kind is confirmed and refused by a holder of the capability
  `payments:review`. A refusal there must give a reason (1 to 300 characters),
  because the payer is told it.

Each is refused the other's with a 403 (`test/endpoint/admin/payment-review.test.ts`).
An operator who holds only `payments:review` is not shown the payments of a kind
with a desk of its own.

`payments:review` is one of the kernel's capabilities, named by the payments
module (`src/modules/payments/back-office.ts`). It expands to `payments.list`
and `payments.process`, which are what the queue's guards ask. The system roles
`developer`, `super_admin` and `fulfillment` hold it, which are the system
roles that hold `orders.create`. A custom role is not changed by an upgrade: an
operator grants it in the role editor
(`docs/upgrade-notes/payments-review-capability.md`). A kind without `review`
has no organisation of its own at the queue: a holder of `payments:review`
settles it anywhere in the instance.

## Who is told

| Event                        | To        | When                                                                           |
| ---------------------------- | --------- | ------------------------------------------------------------------------------ |
| `payments.confirmed`         | the payer | the money arrived, unless the kind says it itself (`tellsPayerOfConfirmation`) |
| `payments.rejected`          | the payer | an operator refused the receipt; carries the reason                            |
| `payments.receipt_submitted` | ops       | a payer claimed an offline payment; carries the kind and the amount            |
| `payments.amount_mismatch`   | ops       | a confirmation named another amount; once per attempt                          |
| `payments.needs_review`      | ops       | money arrived and was not applied; once per attempt and mark, with the reason  |

Each is sent once per attempt (a dedupe key on the attempt's id). The built-in
copy is English only, because built-in copy has one locale; an instance writes
its own language's in the notification templates.

## The pieces

- **`src/services/payments/providers/types.ts`** — the `PaymentProvider`
  contract: `startPayment` (begin a payment → a client secret, a redirect, or
  nothing), `resume` (fetch a fresh client secret/status), `cancel` (withdraw a
  started payment at the gateway; a provider that resumes must offer it, #9:
  F-106; one already withdrawn counts as withdrawn), `refund`,
  `publicConfig` (non-secret browser config), `supportsCurrency`. Payments are
  directional: `IN` (a purchase, a wallet top-up) and `OUT` (a payout).
- **`registry.ts`** — `getPaymentProvider` / `listPaymentProviders`, over the
  gateways the composition holds (M72 T72.4). The payments module lists the
  three the core ships in `src/modules/payments/domain.ts`; a module contributes
  another through its manifest's `paymentProviders`. Nothing registers a gateway by
  being imported.
- **`define.ts`** — `definePaymentProvider`, the port check the composition
  runs over every gateway at boot: `startPayment` and `refund` implemented, an
  optional method a function when present (`supportsCurrency` included), and a
  declared capability (`supportsMandates`, `supportsReturn`) backed by the
  methods it needs.
- **`stripe.provider.ts`** — a thin adapter over `lib/stripe`. The money-moving
  code still lives in `lib/stripe`; this only maps the port onto it.
- **`payment-provider.service.ts`** — `resolveDefaultPaymentProviderKey()` reads
  the `payments_default_provider` shop setting and **falls back to Stripe** when
  it is unset or names a provider that is not registered, so the store can never
  be left with no way to take money.

## The transaction ledger

`PaymentTransaction` (`payment_transactions`) records every attempt to move
money, gateway-agnostically:

- `providerKey`, `direction` (IN/OUT), `amountMinor` + `currencyCode`, `status`
  (`PENDING → CONFIRMED | FAILED | CANCELLED`; an offline attempt inserts a
  `CLAIMED` step — see below);
- `organizationId`: whose money it is, the organisation of the record it pays for,
  as the record's kind says when the payment is made (#222). Null is the
  instance's: a wallet's top-up. It is never written again, and an order never
  changes organisation, so a payment and its order cannot disagree;
- `providerRef` (the gateway's own id — a Stripe PaymentIntent id, a bank token)
  `@unique`, and `bankRef` (a verification receipt number);
- `providerChargeId` — the gateway's own id of the charge that paid, where it
  names one apart from the attempt; unique with `providerKey` (review P3);
- `trackingCode` `@unique` (`PAY-<year>-<seq>`, the number from the database
  sequence `payment_transactions_tracking_seq`) — a human code for receipts and
  the admin grid; `receiptAssetId` — an offline receipt image; `claimedAt` — when
  an offline receipt was submitted;
- `relatedType` / `relatedId` — what the payment is **for**: the key of a
  payable kind (`"order"`, `"wallet_deposit"`, a project's own) and the record's
  id, which is how a settlement finds its way back without the payment layer
  knowing anything about carts or wallets;
- `methodKey` — the payment method the payer chose, where one was chosen;
  `reason` — why an operator refused it; `opsFlag` — something for a person to
  look at (the marks are listed under "Money that arrived is never dropped");
- `idempotencyKey` `@unique` — a retried "start payment" writes at most one row,
  and a redelivered webhook confirms at most once.

## Order payments

`startPaymentForOrder` (`services/checkout/payment.service.ts`) resolves the
default provider, records a PENDING `PaymentTransaction` (`relatedType: "order"`),
asks the provider to start the payment, and mirrors the provider's ref onto the
order (`paymentProviderKey` + `paymentIntentId`) so the webhook and any refund
reach the same gateway that was charged. The card is charged only for
`total − walletApplied` (T29.17c).

Refunds (`pre.refund_payment` order effect) resolve the provider from
`order.paymentProviderKey` and call `provider.refund`, capped at the card
portion. The Stripe webhook confirms the `PaymentTransaction` by
`providerRef`, idempotently; a declined card leaves it open and Stripe's own
cancellation closes it (see "A decline is not an ending").

## Offline / manual payments (T29.25b)

Not all money moves through a gateway. The **`offline` provider**
(`providers/offline.provider.ts`) is the twin of the shipping "manual" carrier:
it moves no money. `startPayment` opens an attempt whose `kind` is `none` (there
is nothing for the browser to finish) and whose status is `awaiting_receipt`;
`refund` is a no-op (an operator returns the money by hand).

The flow (the customer's two steps in `services/checkout/offline-payment.service.ts`,
the operator's in `services/payments/payment-settlement.service.ts`):

1. **Start** — `POST /checkout/:orderId/offline-payment { paymentMethodKey }`.
   The method must be enabled and `isOffline`; a PENDING `PaymentTransaction` is
   recorded through the offline provider and the order mirrors it
   (`paymentProviderKey: "offline"`, `paymentIntentId: "offline:<txn>"`). The
   customer gets the method's `description` (bank details) + the `trackingCode`.
2. **Receipt** — `POST /checkout/:orderId/offline-payment/receipt
{ reference?, receiptAssetId? }`. At least one proof is required; the attempt
   moves **PENDING → CLAIMED** (`claimedAt`, `bankRef`, `receiptAssetId`).
3. **Confirm / reject** (admin; `orders.create` for an order's payment, see
   the queue above) — `POST /admin/payments/transactions/:id/confirm` settles
   **CLAIMED → CONFIRMED** and drives the order to paid through the **same**
   workflow the Stripe webhook uses; `.../reject` settles **→ FAILED** and
   marks an order still awaiting money failed. Both are **idempotent** —
   confirming twice settles the order at most once, so no money is created and
   nothing is charged twice.

Both of the customer's steps are `paymentsApi.start` and
`paymentsApi.submitReceipt` underneath, for the `order` kind; the routes, their
bodies and their errors are the checkout's own and did not change.

## The generic payment webhook (T29.25c)

Redirect/async gateways confirm out-of-band, so the seam has an inbound half:
`POST /webhooks/payment/:providerKey` (`controllers/webhooks/payment-webhook.controller.ts`)
— the Stripe webhook's gateway-agnostic twin.

🔒 The signature is verified **before** anything reads or writes a payment or an
order, the Stripe webhook's posture: an unknown/unregistered provider → **404**;
a missing `PAYMENT_WEBHOOK_SECRET` (the surface is not armed) → **503**; a bad
`x-signature` (constant-time HMAC-SHA256 over the **raw** body) → **401**; a
verified payload → **202**. The route keeps the raw body via its own content-type
parser, exactly like the Stripe and carrier webhooks.

The payload is `{ providerRef, status, amountMinor, currencyCode, bankRef? }`.
`status` maps (`confirmed`/`succeeded`/`paid` → CONFIRMED, `failed`/`declined`
→ FAILED, `cancelled`/`canceled` → CANCELLED; anything else is accepted and
ignored). A verified callback settles the `PaymentTransaction` by its
`providerRef` through `settlePaymentByProviderRef`, which is the one `settle`:
gateway callbacks and operator clicks reach a payable kind identically.

🔴 **A confirmation carries the amount and the currency the gateway took**
(M81 T81.8). They are compared with the attempt's, and a confirmation without
them is refused like one that names another amount: still 202 (the signature
verified), nothing settled, the attempt flagged and ops told. Before 2.0.0 a
signed `{ providerRef, status: "confirmed" }` settled whatever the attempt was
for.

🔒 **The attempt must be the URL's provider's** (review P5). One secret arms the
surface for every provider, so `:providerKey` is the only thing that says whose
word a payload is: `settlePaymentByProviderRef` takes it, and a reference that
names an attempt started through another provider settles nothing, in either
direction, for a confirmation or a closure. The answer is the 202 an unknown
reference gets, and a warning in the log names both providers.

**Idempotent** by `providerRef`: a redelivery, an unknown ref, or an
already-confirmed attempt is a no-op. A confirmation for an attempt that had
`failed` or been `cancelled` confirms it.

## Wallet top-ups ride the seam (T29.17d)

A wallet deposit is not a special case — it is the seam used for something other
than an order. The wallet opens a PENDING `WalletDeposit` and hands it to
`startDepositPayment` (`services/payments/wallet-top-up.service.ts`, reached
through the wallet's `wallet.topUp.payment`), which records a
`PaymentTransaction` with `relatedType: "wallet_deposit"` and starts a payment
through the method the buyer chose, or the default provider where the request
names none (metadata `{ depositId }`).

What the attempt is for is read from the deposit by the `wallet_deposit` kind,
never from the request. A deposit of a free amount owes what it credits, in the
wallet's currency. A deposit of a **top-up product** owes the product's price as
the deposit recorded it, in the price's currency, which need not be the
wallet's (M81 T81.9, D81.7): the attempt is for 50,000 of one currency, every
confirmation is compared with that, and what is credited is the deposit's own
amount, 10,000 of another. A deposit opened to be bought at a store owes
nothing here: a store's receipt confirms it, and it is not payable by naming
it. A start that is refused before an attempt is written (a method that is not
enabled, a currency it cannot take) closes the deposit it was opened for.

Confirmation credits the wallet **once** — `creditPaidDeposit`
appends a `DEPOSIT` CREDIT keyed `deposit:<id>` (idempotent) and marks the deposit
PAID — and it does so as the `wallet_deposit` payable kind's `onConfirmed`,
in the settlement's own transaction, whichever path confirmed it: a gateway's
webhook, a return, a relay, or an operator approving a receipt (which, before
2.0.0, moved the payment's status and never credited the wallet). A
failed/cancelled payment never credits; one that a gateway confirms after it
was closed does, and a second payment of a deposit already credited is marked
for an operator and credits nothing (see "Money that arrived is never
dropped"). So the money-safety is the ledger's, and adding a new gateway for
top-ups is, again, just a provider.

## The admin transactions grid (T29.25d)

`GET /admin/payments/transactions` (`payments:review`, or `orders.list`) is the read-only ledger
view — the Quark transactions page's twin. Newest-first, paginated
(`page`/`pageSize`, default 20, max 100), with filters: `trackingCode` (partial,
case-insensitive), `providerKey`, `status`, `relatedType`, `kind`, `opsFlag`, an amount range
(`amountMin`/`amountMax` in minor units) and a date range
(`createdFrom`/`createdTo`). The response
(`{ transactions, total, page, pageSize }`) is `cache-control: no-store`. The DTO
carries only what a payment IS — a `PaymentTransaction` holds no credentials
(those live encrypted on the payment method), so nothing sensitive is exposed.

## The re-check of pending gateway payments (#174)

A verify that times out leaves its attempt `PENDING`. Before #174 nothing asked
about it again unless the payer's browser came back, so a bank could hold the
money while nothing was credited. One job, for every gateway, now asks.

- **Where.** `payment-recheck.service.ts`, run by the kernel's reminder worker
  every 3 minutes (`PAYMENT_RECHECK_INTERVAL_MS`, installed at boot; the
  payments module's schedule `payment-recheck`, which runs whatever the
  switches say).
- **Whom it asks.** The oldest `PENDING` attempts, at least 2 minutes old and
  200 at a time, of the providers that implement the port's optional
  `recheck(attempt)`. A provider without it is never asked and none of its
  attempts is failed here: an offline receipt waits on an operator.
- **What it asks with.** The gateway kit keeps, on the attempt
  (`returnFields`), the fields of a return that the gateway's verify needs
  (Mellat's `SaleReferenceId`, Saman's `RefNum`), written before the bank is
  asked; never a card number. The re-check asks as a second return would. A
  gateway that can find a payment by our reference alone also has a lookup,
  used where no return came back.
- **What it does.** A payment the gateway confirms is settled through the
  return's own path (`settleGatewayOutcome`): the amount compared, written once,
  safe against a return at the same moment. A different amount is failed, as a
  return fails it. Anything else (not paid yet, cancelled, unknown, the bank
  unreachable) waits for the next tick.
- **The window.** `payments_recheck_window_minutes` (30) from the start of the
  attempt. A provider may declare a longer one: Asan Pardakht, which settles a
  payment nobody verified after 12 hours, is asked for 24, hourly once past
  the instance's window (`recheckWindowMs`, `recheckEveryMs`; the pace is a
  Redis key per attempt). When the window ends without a payment the attempt
  is `FAILED`, its `reason` a catalogue key the payer's and the operator's
  reads resolve in their language (`payment.recheck.window_ended`). Where the
  gateway never answered at all it is also marked
  `payments.recheck_unresolved` and the operators are told. A later return
  still confirms a failed attempt (review P2).
- **Isolation.** One attempt's fault is that attempt's; a gateway that does not
  answer is not asked again in the same tick.
- **Its log.** One line per attempt (`payment recheck: an attempt`, with what
  the gateway answered and what was done) and one per tick with the counts.

| Gateway                                   | How it is re-checked                                                               |
| ----------------------------------------- | ---------------------------------------------------------------------------------- |
| Zibal, Vandar, NextPay, Aqayepardakht     | by our reference (verify, or Vandar's transaction lookup)                          |
| Sadad, Parsian, Pasargad                  | by our reference (verify, confirm, inquiry)                                        |
| Asan Pardakht                             | by our invoice (`TranResult`), for 24 hours                                        |
| Mellat, Saman, BitPay, PayPing, Iran Kish | from the fields the payer's return named                                           |
| ZarinPal                                  | by our reference: `inquiry`, then `verify` only for a payment it calls paid (#338) |
| Stripe, offline, relays                   | not re-checked                                                                     |

A Mellat, Saman, BitPay, PayPing or Iran Kish payer who never came back leaves
nothing to ask with: the attempt is failed when its window ends, and a return
after that still confirms it.

## Adding a provider (future)

> **The first one is being added now: ZarinPal (#2, M62b T62.4).** Its protocol, how it meets the
> port, and the six things that will bite are in [`payments-zarinpal.md`](payments-zarinpal.md) —
> including the one place it does **not** meet the port: `refund` is required and ZarinPal documents
> no refund, only a thirty-minute reverse. **A seam with one real implementation is a hypothesis**, so
> what that task discovers about the port is as much its deliverable as the gateway is.

1. A new `x.provider.ts` implementing `PaymentProvider`, `register`-ing itself.
2. Import it from `providers/index.ts`.
3. For a redirect/async gateway, point its callback at
   `POST /webhooks/payment/:providerKey` (above) — it already verifies the
   signature and settles the transaction by `providerRef`.

No change to checkout, the order workflow, or the wallet is required.

> **Iranian redirect gateways (#157).** Saman, Zibal and PayPing, and the gateways after them, are
> built on a shared kit in `providers/iran/` (rial/toman conversion, credentials from the payment
> method, one outbound call with a timeout, the start and return logic). Each gateway's protocol, its
> sources and what is still uncertain are in [`payments-iran-gateways.md`](payments-iran-gateways.md).
