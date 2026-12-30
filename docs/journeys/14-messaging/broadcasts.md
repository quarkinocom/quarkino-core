# Broadcasts

An operator writes one message, in each language, chooses a channel and an audience, looks at it on their own phone, sees what it will cost, and sends it to everybody in it: now or on Thursday at nine.

## Who, and what must be true first

- **Operator** "Broadcasts": `broadcasts.list`, `.view`, `.create`, `.edit`, `.process` (send, cancel). Developer and super-admin roles only. There is no delete permission: `.edit` deletes a draft, and a broadcast that was sent is kept for good.
- An active [channel](channels.md); its kind's feature on; the kill switch off. A fresh install has one, the inbox, so a broadcast can be drafted and sent before any outside account is connected (#210).
- To send: a fresh [step-up](../01-access/password-and-step-up.md), and an `Idempotency-Key`.
- The class: `marketing` (consent, way out), the default, or `service` (no consent is asked; only the rules for transactional messages apply), which must be confirmed with `confirmService: true`.
- **Only for an operator who speaks for the instance**: its audience is every account. Anyone else is 403
  `broadcast.instance_only`, sending included. A campaign of one organisation is not supported yet ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).

## The map

```mermaid
stateDiagram-v2
  [*] --> DRAFT: "POST"
  DRAFT --> DRAFT: "PATCH, preview"
  DRAFT --> [*]: "DELETE"
  DRAFT --> QUEUED: "send, with step-up"
  QUEUED --> SENDING: "the time has come"
  SENDING --> SENT: "every page is written"
  QUEUED --> CANCELLED: "cancel"
  SENDING --> CANCELLED: "cancel"
  SENDING --> FAILED: "eight tries of the fan-out"
  QUEUED --> DRAFT: "the queue refuses the job"
  FAILED --> CANCELLED: "cancel"
```

**Audiences.** `all_users`: active accounts with no role. `with_identity` with a provider: those who linked that identity; the list answers the providers it takes (`availableAudiences[].paramOptions.provider`), named in the reader's language, as the audiences and their descriptions are. A module may add its own.

## Journeys

### J1. An operator announces new opening hours to everybody by mail

1. `GET /admin/broadcasts/` (status, dates, sort) → the past ones. Nobody duplicates one; they copy the text by hand.
2. `POST /admin/broadcasts/` with channel, audience, class `service` and `confirmService: true`, content per language → 201, `DRAFT`.
3. They go to lunch. `GET /admin/broadcasts/{id}`; `PATCH /admin/broadcasts/{id}` with the correction. `GET /admin/broadcasts/{id}/message` with a language → the message as a recipient would get it (subject, text, HTML, buttons), sent to nobody and free; `refusal` says why nobody would be sent it.
4. `POST /admin/broadcasts/{id}/preview` with the language → one **real** message to themselves, and `estimate: {recipients, metered, unitCostMinor, unitKind, currencyCode, unitsPerMessage, costMinor}`.
5. Step-up; `POST /admin/broadcasts/{id}/send` with the key → 202 with `audienceCount`.
6. `GET /admin/broadcasts/{id}` every few seconds → counts: sent, failed, skipped, pending, and `skippedByReason`: how many were passed over for each reason. Then the mail "your broadcast has finished".

**Result.** Each account in the audience has one row: sent, failed, or skipped with a reason.

**If, and else.**

| What is different                                          | Answer                                                                                                   | What the person sees         | What next                                                          |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------ |
| Channel inactive, gone or without provider                 | 422 `broadcast.channel_unusable`                                                                         | —                            | Another channel                                                    |
| Audience unknown / its parameters wrong                    | 422 `broadcast.audience_unknown` / `audience_params_invalid`                                             | Why, in their language       | Correct it                                                         |
| The default language has no text                           | 422 `broadcast.default_locale_missing`                                                                   | On that tab                  | Write it: everybody without a language of their own gets it        |
| A language that is off                                     | 422 `broadcast.locale_not_enabled`                                                                       | —                            | —                                                                  |
| Empty text / no subject on mail, inbox or push             | 422 `broadcast.text_required` / `subject_required` with the language                                     | On that tab                  | —                                                                  |
| A picture or buttons on a kind without them                | 422 `broadcast.content_not_for_kind`; bad buttons `buttons_invalid`; file gone `asset_unknown`           | —                            | —                                                                  |
| An unknown class / not a date                              | 422 `broadcast.class_invalid` / `schedule_invalid`                                                       | —                            | —                                                                  |
| `service` without `confirmService: true`                   | 422 `broadcast.service_needs_confirmation` on `confirmService` (F-540)                                   | "Does this sell anything?"   | Confirm, or choose marketing                                       |
| Preview: the operator has no verified address or no device | 400 `notification.test_send_email_unverified` / `_phone_unverified` / `_no_push_device`, and no estimate | Why                          | Verify own address                                                 |
| Preview: kill switch, number in no list, no linked chat    | 200, `SKIPPED` with the reason, and the estimate all the same                                            | Why they got nothing         | —                                                                  |
| The channel has no price                                   | `costMinor: null`                                                                                        | "Unknown cost", never 0      | Set the price                                                      |
| No fresh step-up                                           | 403 with the step-up code                                                                                | The password sheet           | Confirm and send again with the **same** key                       |
| No key / a key with another body / still running           | 400 `idempotency.key_required` / 409 `key_reused` / 409 `in_progress`                                    | —                            | One key per press of "Send"                                        |
| Second click, two tabs, two operators                      | The first answer replayed, or 409 `broadcast.not_a_draft`                                                | Sent once                    | —                                                                  |
| The network dies after "Send"                              | Unknown                                                                                                  | Read it: `QUEUED` means yes  | Or repeat with the same key                                        |
| Class switched off in events / kind off / kill switch      | 409 `broadcast.class_switched_off` / `kind_feature_off` / `kill_switch`                                  | Told now, not as 5 000 skips | Switch, send again                                                 |
| Nobody in the audience                                     | 202, `audienceCount: 0`, `SENT` at once                                                                  | —                            | The screen should have said so at preview                          |
| The queue does not answer                                  | 503 `broadcast.queue_unavailable`; the broadcast is a draft again (F-238)                                | Not sent                     | Send again; a process that died in between is re-queued by a sweep |
| Edited after sending                                       | 409 `broadcast.not_a_draft`                                                                              | —                            | —                                                                  |

**What else changes.** Audits Created, Updated, Previewed, Sent (with the audience's size), Cancelled. Deliveries in the log. Cost in usage. When the fan-out gives up, the event `broadcasts.failed` tells the sender by email and inbox (F-539).

**Order and time.** Sending writes the state first, the job second. The fan-out writes pages of 100 and paces itself at 90 % of the channel's rate, behind every ordinary message: a sign-in code overtakes it. Ten thousand SMS at two a minute is three and a half days: the screen should divide. **Can it be taken back.** J3, for what has not gone.

### J1b. An operator throws a draft away

1. `DELETE /admin/broadcasts/{id}` → 204. The draft is gone.

**If, and else.** Sent already, whatever became of it: 409 `broadcast.not_a_draft`, and it stays: it is the record of who was written to. Gone already: 404 `broadcast.not_found`. A delete and a send at once: one wins, the other gets its 409 or 404.

**What else changes.** Audit Deleted, with the title. A preview that was sent stays in the delivery log, which never named the broadcast. **Order and time.** — **Can it be taken back.** No.

### J2. An operator schedules a marketing message

1. `POST` with `class: marketing` and `scheduledAt`; preview; send → 202 and `QUEUED` until then.

**Result.** At that time the audience is read **anew**: who joined since is in, who left is out.

**If, and else.** A time in the past: at once. The text cannot be changed while it waits: cancel and copy. Consent is asked per person at the sending: no confirmed newsletter subscription → `SKIPPED`. A previous purchase is **not** enough here, as it is for a reminder (fan-out.ts:229). Consent is the newsletter's, recorded for the account's **email**, also when the message goes by SMS or chat; an account without an email has none. The message carries the newsletter's own unsubscribe link, also on other kinds; with none, the person is skipped. A kind switched off before the time: all skipped, with the reason.

**What else changes.** — **Order and time.** The instance's clock; no "in each recipient's own morning". No quiet hours apply. **Can it be taken back.** Cancel before the time: nobody hears anything.

### J3. Halfway, an operator sees a wrong price

1. `POST /admin/broadcasts/{id}/cancel` → 200 `CANCELLED`. No step-up: stopping must be quick.

**Result.** Waiting rows become `SKIPPED` in the same transaction; no further page is written. What a gateway has taken is gone.

**If, and else.**

| What is different                      | Answer                                                      | What the person sees         | What next                       |
| -------------------------------------- | ----------------------------------------------------------- | ---------------------------- | ------------------------------- |
| A draft                                | 409 `broadcast.not_cancellable`                             | —                            | Delete it (J1b)                 |
| Already cancelled                      | 200, the same                                               | —                            | —                               |
| Already sent                           | 409                                                         | —                            | A correction is a new broadcast |
| `FAILED`                               | 200 `CANCELLED`; the rows it had queued are skipped (F-539) | The rest stops               | —                               |
| A row is at the gateway at that moment | It goes                                                     | Counts settle after a moment | —                               |

**What else changes.** Audit; the final counts stay. **Order and time.** The row's lock orders cancel and page. **Can it be taken back.** No: it cannot be resumed.

### J4. An operator looks at who did not get it

1. `GET /admin/broadcasts/{id}/deliveries` → `FAILED` by default, or `SKIPPED`; cursor; account ids, reasons, and no addresses.
2. Per account, on to the person's page.

**Result.** "No phone", "opted out", "no device", or a gateway's class of error.

**If, and else.** No list of those who **got** it here. After 90 days the rows are purged. The counts stay on the broadcast; the reasons go with the rows (`skippedByReason: null`). "Send again to those who failed" does not exist. Empty: everybody got it.

**What else changes.** Nothing. **Order and time.** — **Can it be taken back.** —

## Seen as a product

1. **Fixed (F-238):** a broadcast whose queue refuses its job is put back to its previous state and the sender gets a 503 (`sendBroadcast`, `revertQueuedBroadcast`, broadcast.service.ts), and `redriveStrandedBroadcasts` (broadcasts/redrive.ts) gives a stranded `QUEUED` one its job.
2. **Fixed (F-539):** when the fan-out gives up, the event `broadcasts.failed` tells the sender, and a `FAILED` broadcast can be cancelled, which skips its queued deliveries (`src/services/notifications/broadcasts/settle.ts`, `src/repositories/notifications/broadcast.repository.ts`).
3. **Fixed (F-540):** the class defaults to `marketing`, and `service` needs `confirmService: true`, else 422 `broadcast.service_needs_confirmation` (`src/services/notifications/broadcasts/broadcast.service.ts` `checkedClass`). Nothing still looks at the words.
4. **Fixed (F-541):** the preview carries the consent record's sample way-out link, the one recipients get; the operator's own account link is used only when no consent record gives one (`previewUnsubscribeUrl`, broadcast.service.ts).
5. The estimate is of everybody in the audience. Show beside it how many have no address or no consent; today that is learned afterwards.
6. Ask for the number ("type 4 218 to send") instead of a second "are you sure".
7. Wanted: duplicate, retry the failed, a test to a colleague, a send window in hours.
8. The finished notice goes to the sender's email only; somebody without one learns nothing.

## Operations told here

| Operation                               | Journey | Scenario                                                                                     |
| --------------------------------------- | ------- | -------------------------------------------------------------------------------------------- |
| `GET /admin/broadcasts/`                | J1      | [scenario](../../endpoints/scenarios/admin-broadcasts/GET_admin_broadcasts.md)               |
| `POST /admin/broadcasts/`               | J1, J2  | [scenario](../../endpoints/scenarios/admin-broadcasts/POST_admin_broadcasts.md)              |
| `GET /admin/broadcasts/{id}`            | J1      | [scenario](../../endpoints/scenarios/admin-broadcasts/GET_admin_broadcasts_id.md)            |
| `GET /admin/broadcasts/{id}/message`    | J1      | [scenario](../../endpoints/scenarios/admin-broadcasts/GET_admin_broadcasts_id_message.md)    |
| `PATCH /admin/broadcasts/{id}`          | J1      | [scenario](../../endpoints/scenarios/admin-broadcasts/PATCH_admin_broadcasts_id.md)          |
| `DELETE /admin/broadcasts/{id}`         | J1b     | [scenario](../../endpoints/scenarios/admin-broadcasts/DELETE_admin_broadcasts_id.md)         |
| `POST /admin/broadcasts/{id}/preview`   | J1, J2  | [scenario](../../endpoints/scenarios/admin-broadcasts/POST_admin_broadcasts_id_preview.md)   |
| `POST /admin/broadcasts/{id}/send`      | J1, J2  | [scenario](../../endpoints/scenarios/admin-broadcasts/POST_admin_broadcasts_id_send.md)      |
| `POST /admin/broadcasts/{id}/cancel`    | J3      | [scenario](../../endpoints/scenarios/admin-broadcasts/POST_admin_broadcasts_id_cancel.md)    |
| `GET /admin/broadcasts/{id}/deliveries` | J4      | [scenario](../../endpoints/scenarios/admin-broadcasts/GET_admin_broadcasts_id_deliveries.md) |
