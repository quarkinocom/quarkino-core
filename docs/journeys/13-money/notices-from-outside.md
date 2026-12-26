# Notices from outside

Six addresses where a machine, not a person, speaks to the instance: two for money, one for parcels, two for chat bots, one for message delivery. Nobody sees them; people feel them when an order turns "paid" by itself, or does not. The question in each is the same: who are you, have I heard this before, and what do I believe.

## Who, and what must be true first

- **A machine** with a shared secret. No session, no permission, no switch (the chat addresses exist only when the `chat_bots` module is composed).
- **The instance's developer or operator** arms each: `PAYMENT_WEBHOOK_SECRET`, the card gateway's signing secret, `SHIPPING_WEBHOOK_SECRET` in the environment; a message channel's `webhookSecret` and a bot's webhook stored on the channel (14-messaging).
- The body must reach the server byte for byte: signatures are over the raw body.

## The map

```mermaid
flowchart TD
  IN["POST arrives"] --> K{"Known address?"}
  K -->|"no"| E404["404 unknown_provider"]
  K -->|"yes"| S{"Secret configured?"}
  S -->|"no"| E503["503: not armed"]
  S -->|"yes"| P{"Proof right?"}
  P -->|"no"| E401["401, or 400 for the card gateway"]
  P -->|"yes"| SEEN{"Seen before?"}
  SEEN -->|"yes"| OK["Accepted, nothing done"]
  SEEN -->|"no"| DO{"Can it be applied?"}
  DO -->|"yes"| DONE["Settled, then accepted"]
  DO -->|"unknown reference"| LOG["Accepted and logged"]
  DO -->|"our failure"| ERR["5xx: send it again"]
```

## Journeys

### J1. A card payment is confirmed by the gateway

**Where they are.** The customer stares at a spinner; the gateway has the money.

1. The gateway sends `POST /webhooks/stripe` with its signature. The signature is checked over the raw body and the event's id is written to `webhook_events` before anything else is done.
2. `payment_intent.succeeded`: the attempt is found by the gateway's reference and settled with the amount the gateway **received**. The customer's `GET /me/payments/{id}` turns `CONFIRMED` ([paying](paying-for-a-record.md)).
3. 200 `{received: true}`.

**Result.** Paid, once.

**If, and else.**

| What is different                                                | Answer                                                                                                                                                                                                                                                                                            | What the person sees                                                                            | What next                                                                                           |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Signing secret not set                                           | 503 `{received: false}`                                                                                                                                                                                                                                                                           | All card payments stay pending                                                                  | Set it; the gateway repeats                                                                         |
| No signature, or a wrong one                                     | 400 `{received: false}`                                                                                                                                                                                                                                                                           | —                                                                                               | —                                                                                                   |
| The same event again                                             | 200, nothing done                                                                                                                                                                                                                                                                                 | —                                                                                               | —                                                                                                   |
| Our handling throws                                              | The claim is released, 500                                                                                                                                                                                                                                                                        | A delay                                                                                         | The gateway repeats                                                                                 |
| The process dies while handling                                  | The claim stays unfinished; a repeat after ten minutes retakes it and handles the event, one sooner gets 200                                                                                                                                                                                      | A delay, then paid                                                                              | The gateway repeats; settlement is conditional, so a second handling moves nothing twice            |
| `payment_intent.payment_failed`                                  | 200; the attempt stays open, the order notes the decline                                                                                                                                                                                                                                          | Try another card                                                                                | —                                                                                                   |
| `payment_intent.canceled`                                        | 200; `CANCELLED`                                                                                                                                                                                                                                                                                  | Withdrawn                                                                                       | —                                                                                                   |
| Another amount or currency than the attempt                      | 200; stays open, `payments.amount_mismatch`                                                                                                                                                                                                                                                       | Waiting                                                                                         | Operator ([review](payment-review.md) J3)                                                           |
| An intent the instance has no attempt for, belonging to an order | 200; commerce compares with what is owed, records an attempt                                                                                                                                                                                                                                      | Order paid, or recorded and flagged                                                             | —                                                                                                   |
| `charge.refunded` for an order                                   | 200; the order's refunded total is raised to the gateway's figure for the card's part, part or whole, and what it adds is written as a refund attempt; a repeat or a late notice adds nothing; the order moves to refunded, without refunding again, once the card's part is back in full (F-103) | Each part shows among the order's refunds; the order stays where it was until the whole is back | A refund of ours whose call never answered stays for [the refund desk](../11-order-desk/refunds.md) |
| `charge.refunded` for a wallet top-up                            | 200; the credit is taken back, the whole or the same share as was refunded; spent: wallet frozen, ops told once                                                                                                                                                                                   | The balance falls by what went back to the card                                                 | A frozen wallet: by hand, [wallet desk](wallet-desk.md)                                             |
| `charge.dispute.created`, `charge.dispute.closed`                | 200; the payment is marked `payments.disputed` and ops told; lost: `payments.dispute_lost`, ops told; won: the mark comes off. No money, order or credit moves (#338)                                                                                                                             | —                                                                                               | An operator answers it at the gateway                                                               |
| A membership renewal's own event                                 | 200; nobody takes it                                                                                                                                                                                                                                                                              | —                                                                                               | The renewal got its answer from its own call                                                        |
| Any other event                                                  | 200, ignored                                                                                                                                                                                                                                                                                      | —                                                                                               | —                                                                                                   |

**What else changes.** As in paying: record, messages, flags.

**Order and time.** Notice and return may cross; a decline can come after a success and changes nothing, because only an open attempt is declined.

**Can it be taken back.** No.

### J2. A bank or a home-grown gateway reports a payment

**Where they are.** A developer connected a gateway that has no adapter of its own.

1. It posts `POST /webhooks/payment/{providerKey}` with `x-signature`, the hex HMAC-SHA256 of the body, and `{providerRef, status, amountMinor, currencyCode, bankRef}`.
2. Words taken as paid: confirmed, succeeded, paid. Failed: failed, declined. Cancelled: cancelled, canceled.
3. 202 `{accepted: true}`.

**Result.** Settled when the reference is known, belongs to **this** provider and the amount agrees.

**If, and else.**

| What is different                                                                            | Answer                                        | What the person sees          | What next                                  |
| -------------------------------------------------------------------------------------------- | --------------------------------------------- | ----------------------------- | ------------------------------------------ |
| Provider not registered                                                                      | 404 `unknown_provider`                        | —                             | Fix the address                            |
| Secret not set                                                                               | 503 `webhook_not_configured`                  | —                             | Set it                                     |
| Wrong signature                                                                              | 401 `invalid_signature`                       | —                             | —                                          |
| Body not JSON, unknown word, unknown reference, a `status` or `providerRef` that is not text | 202                                           | Nothing; a log line           | The sender believes it was used            |
| "paid" without a whole `amountMinor` and a currency                                          | 202; not believed, `payments.amount_mismatch` | Waiting                       | Operator                                   |
| The record refuses                                                                           | The record's 4xx, or 5xx                      | Flag `payments.apply_refused` | The gateway repeats and may meet it again  |
| No `bankRef` in the notice                                                                   | 202; the stored bank reference stays          | —                             | —                                          |
| An old notice sent again                                                                     | 202, nothing done                             | —                             | No timestamp is checked; repeating is safe |

**What else changes.** As J1. **Order and time.** A later "paid" reopens `FAILED` and `CANCELLED`; a later "failed" does nothing to `CONFIRMED`.

**Can it be taken back.** No.

### J3. A carrier reports a parcel

**Where they are.** A developer reads that there is a carrier address and points a carrier at it.

1. `POST /webhooks/carrier/{providerKey}` with the same kind of signature.
2. 202. Nothing happens: the address verifies and does nothing (experimental).

**If, and else.** 404 unknown provider, 503 `SHIPPING_WEBHOOK_SECRET` not set, 401 wrong signature. The parcel's state on the order is typed by hand (11-order-desk). **Dead end** for a person who hopes for automatic tracking.

**Result, side effects, time, taking back.** None.

### J4. A customer writes to the bot

**Where they are.** A chat with the instance's bot; they press a button.

1. The messenger posts the update to `POST /webhooks/chat/{channelId}`, proof in a header, or to `POST /webhooks/chat/{channelId}/{proof}` where the messenger can send no header. Which one is fixed by the channel's dialect; the weaker door never opens for a channel of the stronger.
2. The proof is compared in constant time before the body is read. Then the update is stored, unique by channel and update number, and a job is queued for that chat (a short wait of 75 ms lets a slightly earlier update overtake).
3. 200 `{ok: true}`: "received", not "handled". The worker runs the handler, one update at a time per chat, in order of number; the bot's answer goes out from there.
4. A question before payment ("may this be paid?") is the one thing answered inside the request, since the messenger gives up after ten seconds.
5. A paid notice settles the payment the invoice was for, as a relay confirmation ([paying](paying-for-a-record.md)).

**Result.** One update, one turn.

**If, and else.**

| What is different                                                                 | Answer                                                                        | What the person sees                | What next                                                                        |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------- |
| Unknown channel, not a bot, switched off, no webhook set, wrong proof, wrong door | 401 `{error: "unauthorised"}`, one answer for all                             | The bot is silent                   | Set the webhook again (15-data-support, chat desk)                               |
| Path not of the right shape                                                       | 400                                                                           | —                                   | —                                                                                |
| Over 1 MB                                                                         | 413                                                                           | —                                   | —                                                                                |
| Not JSON or not an update                                                         | 200 and a warning                                                             | —                                   | —                                                                                |
| The same update again                                                             | 200; if the first is still waiting, its job is queued again                   | —                                   | —                                                                                |
| The handler throws                                                                | Tried 5 times with growing waits (to a minute); the chat's later updates wait | Silence, then an answer             | After the last the update is kept as failed for an operator and the chat goes on |
| The handler does not return within 30 s                                           | Counted as a failure                                                          | Same                                | —                                                                                |
| The answer to the "may be paid?" question does not get out                        | 200, noted on the update                                                      | The messenger cancels their payment | Try again                                                                        |

**What else changes.** A row per update, with the whole payload. The proof in the path is hidden in the instance's own log, but a proxy before it may write it.

**Order and time.** Two chats run beside each other; one chat never does.

**Can it be taken back.** No.

### J5. A message provider says whether a message arrived

**Where they are.** An operator looks at a sent message and wonders if it was read (14-messaging).

1. The provider posts `POST /webhooks/notifications/{providerKey}` signed with the **channel's** secret; every active channel of the type is tried.
2. The receipt is stored once by its event id and put on the attempt: the attempt now shows delivered, bounced and so on.
3. 202, always the same body.

**Result.** The attempt carries a state.

**If, and else.**

| What is different                               | Answer                                        | What the person sees | What next                                         |
| ----------------------------------------------- | --------------------------------------------- | -------------------- | ------------------------------------------------- |
| Provider unknown, or one that sends no receipts | 404 `unknown_provider`                        | —                    | —                                                 |
| No active channel of the type has a secret      | 503 `webhook_not_configured`                  | No receipts at all   | Set it on the channel                             |
| Wrong signature                                 | 401 `invalid_signature`                       | —                    | —                                                 |
| The receipt outruns the attempt's own row       | 202; kept 24 hours and tried again by a sweep | A short delay        | After 24 hours it is given up                     |
| Unreadable, or seen before                      | 202                                           | —                    | —                                                 |
| Storing fails                                   | 202 and a log line                            | State never shown    | The provider will not repeat: the receipt is lost |

**What else changes.** Only the attempt's state. **Order and time.** Of several waiting receipts the one with the latest report time wins, and a receipt older, by the provider's own time, than the state the attempt already holds is recorded as resolved and does not replace it (F-527).

**Can it be taken back.** No.

## Seen as a product

1. **Fixed (F-162):** src/controllers/webhooks/stripe-webhook.controller.ts — a claim carries when it was taken and whether the handler finished (`webhook_events.claimed_at`, `handled_at`). A repeat that finds an unfinished claim older than ten minutes retakes it, one at a time; a claim still fresh stays with its holder. The generic payment webhook takes no claim: it settles by provider reference with a conditional write, which is what makes a second handling harmless.
2. **Fixed (F-163):** a refund of a wallet top-up at the card gateway takes the credit back; see [topping up](topping-up.md). A dispute is not a refund: it is marked on the payment and told to an operator (#338), and nothing is taken back.
3. **Fixed (F-103):** `onChargeRefunded` records a part and the whole through one locked writer (`recordGatewayRefundNotice`, src/services/order/refund-claim.ts) and moves the order to refunded once the card's part is back in full (src/services/checkout/stripe-webhook.service.ts). A notice for the whole used to move the order and leave its refunded total where it was, so an order refunded in full from the dashboard said only its first part was refunded and the sales and tax reports counted the rest as income; a part had no refund attempt, so the reports could not date it. Each raise is now an attempt from a `NOTICE`, for exactly what it adds. A refund of ours was counted when it was claimed, so its notice adds nothing, whether our call is still waiting or never answered; an attempt that never answered stays for the person who resolves it, because a notice names a charge total and no refund. Orders refunded in full before this are not rewritten: the upgrade note `gateway-refund-notices-counted` says how to find them.
4. **Fixed (F-164):** src/controllers/webhooks/payment-webhook.controller.ts — a `status` or a `providerRef` that is not text is no word and no reference: 202 and nothing done, as for an unknown word.
5. **Fixed (F-165):** src/controllers/webhooks/payment-webhook.controller.ts — a notice that names no `bankRef` leaves what the payer gave; a refusal's reason is kept only in the attempt's `reason`.
6. **Fixed (F-527):** the state is written only where the attempt holds none or an older one (`receiptAt` at or before the receipt's report time); an older receipt arriving later is marked resolved and replaces nothing (`src/services/notifications/receipts.service.ts`).
7. The carrier address accepts and forgets (checked). 202 tells the carrier "stored". Either do something or answer 501.
8. One secret signs for every generic provider (checked): whoever holds it can confirm for all of them, though not across providers' references.
9. Nothing shows an operator which addresses are armed and when each last heard something. "The gateway went quiet on Tuesday" is found by customers.
10. The 202 for an unknown reference means a misconfigured gateway fails silently; a counter on the panel would do.

## Operations told here

| Operation                                    | Journey | Scenario document                                                                         |
| -------------------------------------------- | ------- | ----------------------------------------------------------------------------------------- |
| `POST /webhooks/stripe`                      | J1      | [scenario](../../endpoints/scenarios/webhooks/POST_webhooks_stripe.md)                    |
| `POST /webhooks/payment/{providerKey}`       | J2      | [scenario](../../endpoints/scenarios/webhooks/POST_webhooks_payment_providerKey.md)       |
| `POST /webhooks/carrier/{providerKey}`       | J3      | [scenario](../../endpoints/scenarios/webhooks/POST_webhooks_carrier_providerKey.md)       |
| `POST /webhooks/chat/{channelId}`            | J4      | [scenario](../../endpoints/scenarios/webhooks/POST_webhooks_chat_channelId.md)            |
| `POST /webhooks/chat/{channelId}/{proof}`    | J4      | [scenario](../../endpoints/scenarios/webhooks/POST_webhooks_chat_channelId_proof.md)      |
| `POST /webhooks/notifications/{providerKey}` | J5      | [scenario](../../endpoints/scenarios/webhooks/POST_webhooks_notifications_providerKey.md) |
