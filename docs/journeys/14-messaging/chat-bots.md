# Chat bots

A bot is a chat channel that also listens: people write to it, press its buttons, pay in it. This is the operator's half: pointing the messenger at the instance, reading what came in and could not be placed, and giving such an update another go or closing it. The door the messenger knocks on is told in [notices from outside](../13-money/notices-from-outside.md).

## Who, and what must be true first

- The opt-in module `chat_bots`, the features `chat_notifications` and `chat_bots`. Without the module the addresses do not exist.
- **Operator** with `notifications.edit` to set the webhook and to retry or settle an update, `notifications.list` for updates, **speaking for the instance**: inside another organisation 403 `chat_bots.bots_are_the_instances`.
- A chat [channel](channels.md) with the bot's token, and a public https address of the instance.

## The map

```mermaid
sequenceDiagram
  participant O as "Operator"
  participant I as "Instance"
  participant M as "Messenger"
  O->>I: "POST channels/{channelId}/webhook"
  I->>I: "Store a new secret on the channel"
  I->>M: "Set webhook, with that secret"
  M-->>I: "ok, or no: the old secret is put back"
  M->>I: "Update, with the proof"
  I->>I: "Kept once, queued per chat"
  I->>I: "Handled, unhandled, failed or kept"
  O->>I: "GET updates?status=FAILED"
  O->>I: "POST updates/{id}/retry: pending again"
  O->>I: "POST updates/{id}/settle: settled"
```

## Journeys

### J1. An operator puts a bot to work

**Where they are.** The bot's channel page, after verify.

1. `POST /admin/chat-bots/channels/{channelId}/webhook` → 200 `{channelId, dialect, url, proof}`. `proof` says how the messenger proves itself: a header, or a secret in the path.
2. They write to the bot from their phone.
3. `GET /admin/chat-bots/updates?channelId=…` → their message, `HANDLED`.

**Result.** Updates come in. Each run makes a **new** secret; the old one is refused from the moment the new one is stored, and back in force only if the messenger says no. While the messenger's answer is lost, both are accepted.

**If, and else.**

| What is different                        | Answer                                                                                                          | What the person sees  | What next                                        |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------ |
| Not a bot's channel, or gone             | 404 `notification.notification_channel_not_found`                                                               | —                     | —                                                |
| Somebody is doing it now                 | 409 `chat_bots.webhook.busy` (a lock of 60 s)                                                                   | "Wait"                | A minute                                         |
| The bot has no messenger or no token yet | 409 `chat_bots.webhook.not_configured`                                                                          | —                     | The channel's form                               |
| The messenger says no                    | 502 `chat_bots.webhook.refused` with its code; the old secret is put back (F-547)                               | —                     | Usually the token, or an address it cannot reach |
| The new secret cannot be stored          | 500, before the messenger is told: the bot is as it was                                                         | An error              | Press again                                      |
| The messenger's answer was lost, twice   | 502 `chat_bots.webhook.unanswered`; the old secret and the new are both accepted until a run is answered (#341) | Updates still come in | Press again: the same new secret is offered      |
| Channel re-pointed to another bot        | The stored secret is dropped                                                                                    | Silent bot            | Press again                                      |
| The address of the instance moved        | Nothing notices                                                                                                 | Silent bot            | Press again                                      |
| Second click                             | A second rotation, or 409 busy                                                                                  | —                     | Harmless                                         |
| No fresh step-up is asked                | —                                                                                                               | —                     | —                                                |

**What else changes.** Audited. The channel's secret. **Order and time.** Channel first, messenger second [src/services/chat-bots/webhook-registration.ts:86-94]; in between, updates proved with the old secret are refused and the messenger repeats them by its own rules. **Can it be taken back.** There is no "remove webhook": switch the feature off, or deactivate the channel.

### J2. An operator looks for a payment that went nowhere

**Where they are.** "Updates", filter "Kept".

1. `GET /admin/chat-bots/updates?status=KEPT` (also `channelId`, `userId`, `FAILED`, `PENDING`, `HANDLED`; sorted by received or handled) → rows without their content. A kept payment shows `{reference, amountMinor, currencyCode, chargeId, providerChargeId}`.
2. With the reference they look in [payment review](../13-money/payment-review.md) and at the messenger's own books.
3. They settle it there, by hand, and then close the row or give it another go (J3).

**Result.** Nobody's money vanishes without a trace for 30 days.

**If, and else.**

| What is different                        | Answer                                                                       | What the person sees           | What next                                                       |
| ---------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------- |
| Nothing kept                             | Empty list                                                                   | The good case                  | —                                                               |
| `FAILED`                                 | Five tries (2, 4, 8, 16 s; 30 s each)                                        | The update is not retried      | Retry or settle it (J3)                                         |
| `PENDING` long                           | An earlier update of the same chat is running or retrying: one turn per chat | A queue of one person          | Wait; at most a few minutes (_unverified_ if the queue is down) |
| The same update twice from the messenger | One row per channel and update id                                            | —                              | —                                                               |
| Nobody handles this messenger            | `UNHANDLED`, with the reason that no handler is composed (F-546)             | Received by nobody             | A deployment                                                    |
| `?status=UNHANDLED` or `?status=SETTLED` | 400: the filter's list does not hold them                                    | No way to list those rows only | Read the whole list; see "Seen as a product"                    |
| In another organisation                  | 403 `chat_bots.bots_are_the_instances`                                       | Hide the screen                | —                                                               |
| After 30 days                            | Purged                                                                       | —                              | Export what matters                                             |

**What else changes.** Nothing; reading only. **Order and time.** Messages of one chat pass a 75 ms window and then one at a time, in order. The question before a payment is answered inside the request, because the messenger waits for it. **Can it be taken back.** —

### J3. An operator gives a failed update another go, or closes it

**Where they are.** "Updates", a `FAILED` or `KEPT` row. The cause has been put right elsewhere (the payment attempt found, a handler mended by a deployment), or the row has been dealt with by hand.

1. "Try again" → `POST /admin/chat-bots/updates/{id}/retry` → 200 `{update}`: `PENDING`, `attempts: 0`, `handledAt: null`, due now. The chat's turn is asked for at once, and the update is handled like a new one, before any later update of that chat still waiting (lowest messenger id first). The `reason` and `detail` of the last try stay on the row until the next outcome writes its own.
2. A moment later `GET /admin/chat-bots/updates?channelId=…` → `HANDLED`, or `KEPT` or `FAILED` again with a fresh reason.
3. Or "Done" → `POST /admin/chat-bots/updates/{id}/settle` → 200 `{update}`: `SETTLED`, `handledAt` now. The row stays for its thirty days, and the next operator need not look at it again.

**Result.** A retried update has run once more from the start; a settled one is closed as looked at.

**If, and else.**

| What is different                                            | Answer                                                                                                                                                | What the person sees                           | What next                                                                                                                                                                                         |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unknown id, or purged                                        | 404 `chat_bots.update.not_found`                                                                                                                      | —                                              | Reload                                                                                                                                                                                            |
| `PENDING`, `HANDLED`, `UNHANDLED` or `SETTLED`               | 409 `chat_bots.update.not_retryable` / `chat_bots.update.not_settleable`, with the status                                                             | "Only a failed or kept update"                 | —                                                                                                                                                                                                 |
| Second click, two operators, or a retry and a settle at once | One 200; the others 409: the change is made only on a row still `FAILED` or `KEPT` [src/repositories/chat-bots/chat-bot-update.repository.ts:120-135] | The row as the winner left it                  | Reload                                                                                                                                                                                            |
| A kept payment notice                                        | The payment check runs again: settled if the attempt is now found and matches, else `KEPT` again                                                      | —                                              | The confirmation binds a charge to one attempt, so a second payment of it is refused there and marked for an operator [src/services/chat-bots/invoice.ts:228-242] (_unverified_ beyond that path) |
| A failed update                                              | The project's handler runs again from the start                                                                                                       | A reply it sent before it threw may come twice | Settle instead where it did half its work                                                                                                                                                         |
| The queue cannot be reached at the retry                     | 500 and no audit row; the row is already `PENDING` with no job behind it                                                                              | An error, then a row that waits                | **Dead end**: a second retry is 409; the next update of that chat, or the messenger repeating one, takes it along                                                                                 |
| Settled by mistake                                           | `SETTLED` is not `FAILED` or `KEPT`: retry is 409                                                                                                     | —                                              | None                                                                                                                                                                                              |
| No `notifications.edit`                                      | 403                                                                                                                                                   | Hide the buttons                               | —                                                                                                                                                                                                 |
| In another organisation                                      | 403 `chat_bots.bots_are_the_instances`                                                                                                                | Hide the screen                                | —                                                                                                                                                                                                 |

**What else changes.** Audit `chat_bot.update_retried` or `chat_bot.update_settled` on the update, with the channel and `from`, the status it had. A retry puts a chat-turn job on the `chat-bot-updates` queue. Nobody in the chat is told of either.

**Order and time.** The worker takes one turn per chat; a retried update that fails again has five more tries (2, 4, 8, 16 s; 30 s each). The `from` and the status named in a 409 are read before the change, so a race may name a status the row no longer has. The thirty days run from when the update was received [src/modules/chat_bots/models.ts:45]: neither a retry nor a settle extends them.

**Can it be taken back.** Neither. A settled row stays settled; a retried one ends in whatever its new run makes of it.

## Seen as a product

1. The page for a bot should have one line "last update received 3 minutes ago". A dead webhook is otherwise only noticed by customers.
2. **Fixed (F-545):** a `FAILED` or `KEPT` row can be retried or settled (J3).
3. **Fixed (F-546):** an update without a handler ends as `UNHANDLED`, not `HANDLED`.
4. **Fixed (F-547):** the secret is stored before the messenger is told, and put back when the messenger refuses.
5. **Fixed (#341):** a lost answer was read as a refusal: the old secret went back while the messenger might hold the new one, and every update was then refused. Now it is asked once more, and if that is lost too both secrets are accepted until a run is answered, 502 `chat_bots.webhook.unanswered` (`setChatWebhook` in src/services/chat-bots/webhook-registration.ts, `webhookProofHolds` in src/services/chat-bots/webhook-proof.ts).
6. Setting a webhook rotates a credential and asks no step-up, while an outbound webhook's does.
7. **Found:** the list of statuses the schemas know is `PENDING`, `HANDLED`, `FAILED`, `KEPT` [src/models/chat-bots/chat-bot-admin.schemas.ts:13], used by the list's filter and by the row of every answer. `?status=UNHANDLED` and `?status=SETTLED` are refused with 400 although the filter's own description names them, and the answer to a settle carries `SETTLED`, outside the declared enum (it is served: test/endpoint/admin/chat-bots.test.ts:276), so the contract does not describe what is sent.
8. **Fixed (#341):** a retry whose turn cannot be queued puts the row back as it was, so the 500 can be followed by another retry (`retryChatBotUpdate`, src/services/chat-bots/chat-bot-admin.service.ts). The row was left `PENDING` with no job, and the next retry was 409.
9. **Fixed (#341):** the webhook route's description said 409 where the messenger refused; it says 502, as the answer is.
10. A settle is final. An operator who closed the wrong row has no way back; "reopen" would be the retry, and it refuses a settled row.

## Operations told here

| Operation                                            | Journey | Scenario                                                                                                 |
| ---------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `POST /admin/chat-bots/channels/{channelId}/webhook` | J1      | [scenario](../../endpoints/scenarios/admin-chat-bots/POST_admin_chat-bots_channels_channelId_webhook.md) |
| `GET /admin/chat-bots/updates`                       | J1, J2  | [scenario](../../endpoints/scenarios/admin-chat-bots/GET_admin_chat-bots_updates.md)                     |
| `POST /admin/chat-bots/updates/{id}/retry`           | J3      | [scenario](../../endpoints/scenarios/admin-chat-bots/POST_admin_chat-bots_updates_id_retry.md)           |
| `POST /admin/chat-bots/updates/{id}/settle`          | J3      | [scenario](../../endpoints/scenarios/admin-chat-bots/POST_admin_chat-bots_updates_id_settle.md)          |
