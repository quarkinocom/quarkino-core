---
id: POST /webhooks/stripe
auth: machine
feature: "—"
test: test/endpoint/webhooks/stripe.test.ts
dependsOn:
  - POST /checkout/{orderId}/pay
settings:
  - STRIPE_WEBHOOK_SECRET
i18n: n/a
notes: "🔴 Check-then-insert. A concurrent redelivery settles the order three times and 500s twice — #882."
perf:
  notBenchable: "every request must carry a valid HMAC over its own body; a load test measures the signer"
---

# POST /webhooks/stripe — scenarios

- **Auth:** machine — verified by signature, not by a session. The route declares no security scheme.
- **Test:** `test/endpoint/webhooks/stripe.test.ts`
- **Bundle AC 1–4** all land here. **AC 2 is met since wave 5** (#883, fixed); **AC 3 is not** (#882).

## What this endpoint is for

The authoritative "paid" signal. Everything downstream of a customer's card — the order settling,
the stock committing, the coupon counting, the invoice issuing, both emails — hangs off one verified
POST from Stripe.

## Why the route keeps the raw body

The route installs its own `application/json` parser that hands the handler a **string**. A signature
verified over a re-serialised body proves nothing about the bytes the provider sent: key order,
number formatting and whitespace all move through a parse-and-print cycle. S3 is the scenario that
makes this real — it signs an honest body, sends a tampered one, and requires a 400.

A fixture that built the signature from an object and let `inject` serialise it separately would
agree with the implementation by luck. `sign()` in `_fixtures.ts` therefore takes a string, and the
same string is the payload.

## 🔴 Two concurrent deliveries settle the order twice (#882)

```ts
if (await webhookEventExists(event.id)) return reply.code(200).send({ received: true });
await handleStripeEvent(event);
await recordWebhookEvent(event.id, event.type);
```

Check-then-insert. `receipts.service.ts`, in this same repository, states the rule this breaks:

> Deduplicate on the PROVIDER's event id, in the database, by unique constraint and caught violation.
> **Check-then-insert is the canonical webhook race** and it loses under exactly the concurrency a
> retrying provider produces.

Three concurrent deliveries of one event id, five runs each way:

| Order can produce an invoice | HTTP          | `paid` events | notifications |
| ---------------------------- | ------------- | ------------- | ------------- |
| **no**                       | 500, 500, 200 | **3**         | **6**         |
| yes                          | 500, 500, 200 | 1             | 2             |

The second row is not the code being careful. `OrderEffectRun` names what stopped it —
`effect.issue_invoice` FAILED twice on `tx.legalDocument.create()`, so `LegalDocument`'s unique
constraint rolled the losing transactions back and took their `paid` events with them. **A triple
settlement is prevented, accidentally, by a uniqueness constraint in the invoicing subsystem** — and
that constraint is absent for exactly the orders that cannot produce an invoice.

S6 and S7 are the pair. Either alone would mislead: S7 on its own reads as "the endpoint is fine".

Two of the three responses are 500, which Stripe reads as a failed delivery and retries — so the
system converts a benign duplicate into a retry that re-enters the race.

## ✅ An unarmed deployment used to look exactly like an attack — #883, fixed in wave 5

```
BEFORE:  no STRIPE_WEBHOOK_SECRET   -> 400 {"received":false}
         bad signature              -> 400 {"received":false}

AFTER:   no STRIPE_WEBHOOK_SECRET   -> 503 {"received":false}
         bad signature              -> 400 {"received":false}
         no signature header        -> 400 {"received":false}
```

They were byte-identical, so an instance that never set the secret produced a wall of 400s in
Stripe's dashboard, no order ever settled, and nothing said the endpoint was not armed.

The route's comment that its responses are "Stripe's contract, not this API's envelope" is right
about the **bad signature** case — Stripe documents 400 there, and that half did not move. It said
nothing about the unarmed case, and Stripe treats any non-2xx as a failed delivery, so the 503 is
well within its tolerance and asks for the retry that will succeed once the secret lands.

🔴 **What deliberately did NOT move: a missing signature header is still a 400.** The 503 is a
disclosure, and it is one an OPERATOR needs — their deployment cannot settle an order. Answering it
to a caller who simply omitted the header would tell every scanner on the internet whether this
instance is armed, which is the opposite trade. S5b pins that half.

🔴 **And the claim is about a SET of surfaces, so S5d asserts it over the set.** The three siblings
each pin their own 503 in their own file, which is right and cannot see a fourth drifting away from
them — which is exactly what had happened. All four are driven unarmed in one scenario now, so the
next surface added is measured against the rule rather than described by it.

## 🔴 And the idempotence claim is falsified twice over

`handleStripeEvent`'s header says:

> The order-state guards make every path idempotent even without the processed-event table, so a
> replay is safe.

- **Concurrently**, the guard is `paymentStatus === "PAID"` — a check-then-act on a value all three
  deliveries read as `PENDING` before any wrote `PAID`, and `transitionOrder`'s update carries no
  expected-state predicate.
- **Sequentially, with distinct event ids** (S9), `onPaymentFailed`'s guard is
  `paymentStatus !== "PENDING"` and the path deliberately _leaves_ the order pending (#734), so the
  guard never closes and every delivery appends another `payment_failed` event. Stripe sends that
  event once per failed attempt on an intent, so distinct ids for one order are ordinary.

## A decline is one refused try, not the end of the payment (review P1)

A PaymentIntent survives a declined card: it returns to `requires_payment_method` and the customer
pays it with another one, so `payment_intent.succeeded` arrives later **for the same intent**. From
T81.8 until this rule, `payment_intent.payment_failed` settled the recorded attempt `FAILED`, which
is terminal, and that confirmation then moved nothing: the card was charged and the order stayed
unpaid, with nothing flagged. S14 is that sequence. A decline now leaves the attempt `PENDING` and
writes the order's `payment_failed` event as before (S9 is unchanged); what closes an attempt nobody
paid is Stripe's own `payment_intent.canceled` (S15), which also clears the dead intent from the
order so the next payment opens a new one.

## How the constant-time criterion is asserted

AC 1 asks that verification be constant-time. That cannot be measured through `app.inject` — the
noise is orders of magnitude above the signal — so S13 asserts it **where it is decided**: the
verifier contains `timingSafeEqual` and does not compare the digest with `===`. This is the T30.8
precedent, where the liveness scenario asserts the handler mentions no dependency rather than trying
to observe a restart.

## The replay window is a second, independent defence

S12 sends a genuine digest with a six-minute-old timestamp against the five-minute tolerance and
requires a 400. The digest is real; what is refused is its age. Without this a captured request is
replayable for ever, and the processed-event table would be the only thing standing in the way —
which, per #882, is not a thing to rely on.

| #   | Given / When                                               | Then                                                                         | Class              |
| --- | ---------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------ |
| S1  | a verified `payment_intent.succeeded`                      | 200; the order is PAID and `paid`, one `paid` event, one `WebhookEvent`      | happy + round-trip |
| S2  | a verified `charge.refunded`                               | 200; the order is REFUNDED — a second, different verified path               | happy              |
| S3  | 🔴 a valid signature over a MODIFIED body                  | 400; the order is untouched and no `WebhookEvent` is written (AC 1)          | validation         |
| S4  | the wrong secret, no header, and a garbage header          | 400 all three; nothing settles                                               | unauth             |
| S5  | 🔴 no `STRIPE_WEBHOOK_SECRET` vs a forged signature        | **503** vs **400** — an unarmed instance says so (#883, fixed)               | conflict           |
| S5b | a missing signature header, secret present                 | 400 — a bad REQUEST, not an unarmed deployment                               | validation         |
| S5c | an armed deployment, verified event                        | 200 and the order settles — S5's premise                                     | happy              |
| S5d | 🔴 all four inbound machine surfaces, unarmed              | 503 from every one of them — the rule over the set, not four descriptions    | conflict           |
| S6  | 🔴 three CONCURRENT deliveries of one event id, no invoice | 200/500/500; **three** `paid` events; **six** notifications (#882)           | conflict           |
| S7  | 🔴 the same race on an order that DOES issue an invoice    | one `paid` event — stopped by `LegalDocument`'s constraint, not by this code | conflict           |
| S8  | the same event id twice, sequentially                      | 200 twice, one `paid` event — what the table does catch                      | conflict           |
| S9  | 🔴 two DISTINCT ids for one failed intent                  | **two** `payment_failed` events; the order stays PENDING (#882)              | conflict           |
| S10 | a verified event for an order this instance never had      | 200 and no writes — another system's traffic cannot 500 this (AC 4)          | notfound           |
| S11 | a verified event of an unknown TYPE                        | 200, acknowledged and ignored                                                | happy              |
| S12 | a genuine digest with a six-minute-old timestamp           | 400 — the replay window, independent of the dedupe table                     | unauth             |
| S13 | 🔴 the verifier's source                                   | uses `timingSafeEqual`, never `===` on the digest (AC 1)                     | validation         |
| S14 | 🔴 a card declined, then accepted, on the same intent      | 200 twice; the attempt stays PENDING after the decline and the order is PAID | conflict           |
| S15 | `payment_intent.canceled` for a recorded attempt           | 200; the attempt is CANCELLED and the order released for a new payment       | happy              |

**Not applicable:** `forbidden` (no actor to lack a capability), `notfound` in the routing sense
(no path parameter — S10 is the payload equivalent), `ownership`, `list`, `feature-gate`, `locale`
(a machine surface answering a fixed JSON body), `pii` (the response is `{"received":bool}` and
carries nothing), `ratelimit` (no bespoke ceiling; throttling Stripe would drop payment signals).

## A refund notice for part of a charge — #9 (F-103)

Held in `test/integration/stripe-webhook.test.ts`. Every `charge.refunded` moved the whole order to
its refunded state, with that state's effects, for any amount. The notice now carries the charge's
`amount_refunded` (its refunded total so far). Until the card's part (`total − walletApplied`) is
back in full the order stays where it is: `refundedCents` is raised to the notice's amount (never
lowered, so a panel refund's own notice counts nothing twice) and a `partially_refunded` event is
written. The full amount moves it as before. A notice that names no amount is taken as the whole.

## The whole refund counted once, as an attempt

Held in `test/integration/gateway-refund-notice.test.ts`, and on the customer's side in
`test/endpoint/orders/refunds.test.ts` (R11). A notice for the whole moved the order to refunded
and left `refundedCents` where it was: an order of €100 refunded from the gateway's dashboard, €30
and then the rest, said €30 refunded, and the sales and tax reports counted the other €70 as
income. A part raised the total but wrote no refund attempt, so the reports could not date it and
the customer's `refunds[]` did not list it.

A part and the whole now go through one writer, under the order's row lock
(`recordGatewayRefundNotice`). It raises `refundedCents` to the gateway's figure for the card's part
(`total − walletApplied`, less what was taken or given back by hand; a notice with no amount means
all of it that is left) and writes a SUCCEEDED attempt for exactly the difference, with
`refundRefSource` `NOTICE` and no `refundRef`, since the notice names a charge total and no refund.
The order moves to refunded once the card's part is back in full, on the writer's own verdict.

| Given / When                                                       | Then                                                                                |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| €30, then €100, from the dashboard                                 | €100 refunded, two attempts (€30, €70), the order refunded                          |
| the same notice again, or an older figure arriving late            | nothing written; the total never goes down                                          |
| an order with €20 from the wallet, refunded in full                | €80 refunded: the wallet's part never reached the gateway                           |
| a figure larger than the charge                                    | counted up to the charge, and a warning logged                                      |
| our own €30 refund, announced while our call is still PENDING      | counted once, by the claim; the attempt is answered SUCCEEDED when our call returns |
| our own €30 refund whose call never answered (ERROR), announced    | counted once; the attempt stays ERROR for the person who resolves it                |
| the same, then a notice for €45                                    | only the €15 more is written, as a NOTICE attempt                                   |
| our own refund of the whole card part, announced                   | nothing added; the order moves to refunded; the gateway is not called again         |
| an invoiced order, refunded in part and in full from the dashboard | no credit note is issued, as before                                                 |

A notice cannot settle an ERROR attempt: it names the charge's total and no refund, so it cannot say
which attempt went through. Our claim was counted before the gateway was called, so a notice for the
same money finds it counted; the attempt is left for `POST /admin/refund-attempts/{id}/resolve`.
One case is not covered: a dashboard refund whose notice lands while a claim of ours is PENDING is
hidden by the claim, and if that claim is later released (refused, or resolved as failed) the order
sits below the gateway's figure until the gateway's next notice.

## A dispute is marked and told (#338)

Stripe takes the disputed amount from the shop's balance when the dispute opens and gives it back when
it is won ([how disputes work](https://docs.stripe.com/disputes/how-disputes-work)). The notice names the
PaymentIntent, which finds the attempt, an order's or a top-up's. Held in
`test/endpoint/payments/gateways/before-live.test.ts`.

| When                                                       | Then                                                                                              |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `charge.dispute.created`                                   | 200; `opsFlag: payments.disputed`, ops told with the amount and Stripe's category; no money moves |
| `charge.dispute.closed`, or a dispute created already lost | `payments.dispute_lost`, ops told; a later `created` for it changes nothing                       |
| closed as won, or a warning closed                         | the mark comes off                                                                                |
| the payment carries another mark                           | that mark stays; ops are told                                                                     |
| a payment the ledger has no attempt for                    | 200; a line in the log                                                                            |

## `charge.refunded` of an order with two charges (#79)

A notice totals a charge, so it is counted against the charge it names, and the order is refunded once every
charge is back. Tested in `test/integration/order-charges-refund.test.ts`.

| #   | Given / When                                                 | Then                                                                                | Class      |
| --- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------- | ---------- |
| D1  | 🔴 the balance's charge, then the first one's                | each adds what its own charge had not counted; the last moves the order to refunded | round-trip |
| D2  | 🔴 the first part of our own refund, before the next is sent | adds nothing, and the order is not refunded yet                                     | conflict   |
