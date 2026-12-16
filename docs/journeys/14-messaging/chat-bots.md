# Chat bots

A bot is a chat channel that also listens: people write to it, press its buttons, pay in it. This is the operator's half: pointing the messenger at the instance, and reading what came in and could not be placed. The door the messenger knocks on is told in [notices from outside](../13-money/notices-from-outside.md).

## Who, and what must be true first

- The opt-in module `chat_bots`, the features `chat_notifications` and `chat_bots`. Without the module the addresses do not exist.
- **Operator** with `notifications.edit` to set the webhook, `notifications.list` for updates, **speaking for the instance**: inside another organisation 403 `chat_bots.bots_are_the_instances`.
- A chat [channel](channels.md) with the bot's token, and a public https address of the instance.

## The map

```mermaid
sequenceDiagram
  participant O as "Operator"
  participant I as "Instance"
  participant M as "Messenger"
  O->>I: "POST channels/{channelId}/webhook"
  I->>M: "Set webhook, with a new secret"
  M-->>I: "ok"
  I->>I: "Store the secret on the channel"
  M->>I: "Update, with the proof"
  I->>I: "Kept once, queued per chat"
  I->>I: "Handled, failed or kept"
  O->>I: "GET updates?status=FAILED"
```

## Journeys

### J1. An operator puts a bot to work

**Where they are.** The bot's channel page, after verify.

1. `POST /admin/chat-bots/channels/{channelId}/webhook` → 200 `{channelId, dialect, url, proof}`. `proof` says how the messenger proves itself: a header, or a secret in the path.
2. They write to the bot from their phone.
3. `GET /admin/chat-bots/updates?channelId=…` → their message, `HANDLED`.

**Result.** Updates come in. Each run makes a **new** secret; the old one is dead at once.

**If, and else.**

| What is different                                                  | Answer                                            | What the person sees | What next                                                     |
| ------------------------------------------------------------------ | ------------------------------------------------- | -------------------- | ------------------------------------------------------------- |
| Not a bot's channel, or gone                                       | 404 `notification.notification_channel_not_found` | —                    | —                                                             |
| Somebody is doing it now                                           | 409 `chat_bots.webhook.busy` (a lock of 60 s)     | "Wait"               | A minute                                                      |
| The bot has no messenger or no token yet                           | 409 `chat_bots.webhook.not_configured`            | —                    | The channel's form                                            |
| The messenger says no                                              | 409 `chat_bots.webhook.refused` with its code     | —                    | Usually the token, or an address it cannot reach              |
| The messenger accepted and the instance could not store the secret | 500; every update is then answered 401            | A silent bot         | Press again: the only cure, and nothing on the screen says so |
| Channel re-pointed to another bot                                  | The stored secret is dropped                      | Silent bot           | Press again                                                   |
| The address of the instance moved                                  | Nothing notices                                   | Silent bot           | Press again                                                   |
| Second click                                                       | A second rotation, or 409 busy                    | —                    | Harmless                                                      |
| No fresh step-up is asked                                          | —                                                 | —                    | —                                                             |

**What else changes.** Audited. The channel's secret. **Order and time.** Messenger first, channel second; in between, updates are refused and the messenger repeats them by its own rules. **Can it be taken back.** There is no "remove webhook": switch the feature off, or deactivate the channel.

### J2. An operator looks for a payment that went nowhere

**Where they are.** "Updates", filter "Kept".

1. `GET /admin/chat-bots/updates?status=KEPT` (also `channelId`, `userId`, `FAILED`, `PENDING`, `HANDLED`; sorted by received or handled) → rows without their content. A kept payment shows `{reference, amountMinor, currencyCode, chargeId, providerChargeId}`.
2. With the reference they look in [payment review](../13-money/payment-review.md) and at the messenger's own books.
3. They settle it there, by hand.

**Result.** Nobody's money vanishes without a trace for 30 days.

**If, and else.**

| What is different                        | Answer                                                                       | What the person sees      | What next                                                                 |
| ---------------------------------------- | ---------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------- |
| Nothing kept                             | Empty list                                                                   | The good case             | —                                                                         |
| `FAILED`                                 | Five tries (2, 4, 8, 16 s; 30 s each)                                        | The update is not retried | **Dead end**: no "run again" and no "done". Ask the person to write again |
| `PENDING` long                           | An earlier update of the same chat is running or retrying: one turn per chat | A queue of one person     | Wait; at most a few minutes (_unverified_ if the queue is down)           |
| The same update twice from the messenger | One row per channel and update id                                            | —                         | —                                                                         |
| Nobody handles this messenger            | `HANDLED`, with a reason that says no handler is composed                    | Looks fine, did nothing   | A deployment                                                              |
| In another organisation                  | 403 `chat_bots.bots_are_the_instances`                                       | Hide the screen           | —                                                                         |
| After 30 days                            | Purged                                                                       | —                         | Export what matters                                                       |

**What else changes.** Nothing; reading only. **Order and time.** Messages of one chat pass a 75 ms window and then one at a time, in order. The question before a payment is answered inside the request, because the messenger waits for it. **Can it be taken back.** —

## Seen as a product

1. The page for a bot should have one line "last update received 3 minutes ago". A dead webhook is otherwise only noticed by customers.
2. **Found:** there is no action on a `FAILED` or `KEPT` row: no retry, no "settled". The same row is looked at by each operator anew for 30 days.
3. **Found:** an update without a handler ends as `HANDLED`. "Received by nobody" deserves a state.
4. **Found:** the messenger is told before the secret is stored, so a failed write leaves the bot deaf (every update 401) and the answer is a bare 500. Store the new secret as "next" first, and accept both until it is confirmed.
5. Setting a webhook rotates a credential and asks no step-up, while an outbound webhook's does.

## Operations told here

| Operation                                            | Journey | Scenario                                                                                                 |
| ---------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `POST /admin/chat-bots/channels/{channelId}/webhook` | J1      | [scenario](../../endpoints/scenarios/admin-chat-bots/POST_admin_chat-bots_channels_channelId_webhook.md) |
| `GET /admin/chat-bots/updates`                       | J1, J2  | [scenario](../../endpoints/scenarios/admin-chat-bots/GET_admin_chat-bots_updates.md)                     |
