# Templates

What a message reads like: one text per event, kind, audience and language. The code ships the English one; an operator makes it theirs, translates it, looks at it and sends it to themselves.

## Who, and what must be true first

- **Operator** "System > Notifications", an event's "Text": `notifications.view` to read, `.edit` to save, `.create` to preview, to reset and to test-send.
- The language is enabled on the instance.
- For a test send: a verified email or phone, a registered device, an inbox, or a linked chat of their own, depending on the kind.

## The map

```mermaid
flowchart TD
  ASK["Text for the recipient's language"] --> A{"A row in it?"}
  A -->|"yes"| USE["Use it"]
  A -->|"no"| B{"A row in the default language?"}
  B -->|"yes"| USE
  B -->|"no"| C{"Any row, first by language code"}
  C -->|"yes"| USE
  C -->|"no"| D{"The copy built into the code"}
  D -->|"yes"| USE
  D -->|"no"| SKIP["SKIPPED: no template"]
```

## Journeys

### J1. An operator rewrites the order confirmation

**Where they are.** The event, kind `email`, audience "customer", language English.

1. `GET /admin/notifications/events/{key}/templates/{channelKind}?audience=USER&locale=en` → subject, body, the event's variables, `fallsBack`, whether it is customised.
2. They write. Variables are `{{orderNumber}}`; the list beside the editor inserts them.
3. `POST …/preview` with the candidate subject and body → rendered with samples, and `unresolved` for what could not be filled. Nothing is saved. A `push` preview never carries `collapseKey`: the producer sets that when it sends (the device folds notifications by it).
4. `PUT …/templates/{channelKind}` → 200, customised from now on.
5. `POST …/test-send` → 200 `{status: "QUEUED", destination}`, and the mail is in their own mailbox.

**Result.** The next confirmation reads so. Deployments no longer touch this row.

**If, and else.**

| What is different                                                   | Answer                                                                                      | What the person sees                           | What next                                          |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------- |
| A variable the event does not have                                  | 400 `notification.template_undeclared_vars` with the undeclared and the allowed             | Both lists                                     | Correct                                            |
| Language not enabled                                                | 422 `locale.not_enabled`                                                                    | —                                              | Enable it                                          |
| Subject over 300, body over 65 536                                  | 400                                                                                         | —                                              | —                                                  |
| Script or unsafe markup in a mail                                   | Cleaned on saving, silently                                                                 | The saved text differs from what they typed    | Show the answer, not the form's own copy           |
| An event that does not go by that kind                              | 400 `notification.event_channel_unsupported`; unknown kind 400 `…channel_kind_unregistered` | —                                              | —                                                  |
| Nothing exists in any language                                      | 404 `notification.no_template_exists_for_this_event`                                        | An empty editor                                | Save the first                                     |
| An audience the event never addresses                               | 200: saved and never used                                                                   | Nothing                                        | —                                                  |
| Pattern for a kind that has none / unknown arguments / no reference | 422 `pattern_not_supported_for_kind` / `pattern_args_undeclared` / `pattern_ref_required`   | —                                              | [Patterns](approved-patterns.md)                   |
| Buttons on a kind without them                                      | 422 `notification.buttons_not_supported_for_kind`                                           | —                                              | —                                                  |
| More than 8 buttons, both address and data, data over 64 bytes      | 422 `notification.buttons_invalid` with the reason                                          | —                                              | —                                                  |
| Pattern or buttons left out of the body                             | They keep their value                                                                       | —                                              | Send an empty list to clear buttons (_unverified_) |
| A marketing text without `{{unsubscribeUrl}}`                       | 200. Then each send is `SKIPPED` "its template renders no unsubscribe link"                 | Nothing until the log is read                  | The editor must check it                           |
| Two operators                                                       | Last write wins, no version                                                                 | One's text is gone; the audit does not hold it | Keep a copy outside                                |
| Session gone while writing                                          | 401                                                                                         | Sign in                                        | The screen keeps the draft                         |

**What else changes.** Audit `TemplateUpdate`. **Order and time.** The text is rendered when the message is enqueued; a digest renders at its closing. **Can it be taken back.** J3.

### J2. An operator translates it

1. The language switch to another: `GET …?locale=de` → `fallsBack: true` and the English text. The editor says "shown: English".
2. They write German. `PUT` with `locale: de`.
3. Preview in German; test send in German: the language is the request's, not the account's.

**Result.** German recipients read German. Right-to-left languages get the mail's shell in their direction (the shell follows the language of the copy used).

**If, and else.** Saving the fallback unchanged makes a German row with English words, and it no longer follows later English edits. Placeholders are the same names in each language. No list tells which of the events lack a language: [translation review](../04-instance/translation-review.md) covers records, _unverified_ whether templates among them. The recipient's language comes from the account, or what the producer named, or the default.

**What else changes.** Audit. **Order and time.** — **Can it be taken back.** J3.

### J3. An operator goes back to the original

1. `POST …/reset` with audience and language, after a confirmation.

**Result.** For a translation: its row is deleted, and the fallback shown. For English: the code's copy is written back and the row follows deployments again.

**If, and else.** English with no row: 404. A translation with no row: 200, nothing to do. Second click: the same. For an inbox, SMS, push or chat text whose event has its own short copy, the reset writes the **mail** copy instead (see below): send a test after each reset. Buttons and pattern are cleared, also where the code ships them (_unverified_ that any does).

**What else changes.** Audit `TemplateReset`. **Order and time.** — **Can it be taken back.** No: the customised text is gone.

### J4. An operator tests a text that does not arrive

1. `POST …/test-send` → 200 `SKIPPED` with the reason, or `QUEUED`.
2. `GET /admin/notifications/deliveries/?isTest=true` → what became of it ([log](delivery-log-and-tracking.md)).

**If, and else.**

| What is different                                    | Answer                                                  | What the person sees            | What next                                                     |
| ---------------------------------------------------- | ------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------- |
| Email not verified                                   | 400 `notification.test_send_email_unverified`           | —                               | Verify own address                                            |
| No verified phone                                    | 400 `notification.test_send_phone_unverified`           | —                               | [Contact numbers](../01-access/contact-numbers.md)            |
| No device                                            | 400 `notification.test_send_no_push_device`             | —                               | [Register one](push-devices.md)                               |
| The event's feature, the kind's feature, kill switch | 200 `SKIPPED` with those words                          | —                               | —                                                             |
| No channel accepts their number                      | 200 `SKIPPED` "no sms channel accepts this destination" | —                               | Their country is in no list                                   |
| The event is switched off                            | It is sent all the same                                 | A false "it works"              | Use the [event test](events-and-routing.md) for that question |
| A route bound to one channel                         | Ignored: any active channel of the kind                 | Same                            | —                                                             |
| Pattern-only event                                   | Sent as free text                                       | Another message than customers' | **Dead end**                                                  |
| Pressed twice                                        | Two messages, both billed                               | —                               | —                                                             |

**What else changes.** A delivery row marked `isTest`; a billed SMS; audit `TemplateTestSend`. **Order and time.** Through the queue, so seconds later. **Can it be taken back.** No.

## Seen as a product

1. Two tests (event and template) answer two halves of one question. One button "send this to me exactly as a customer gets it", through route, pattern and preference, would replace both.
2. The editor needs: the variables with an example of each, "this language falls back to", the SMS length in parts, and the missing unsubscribe link as an error.
3. **Found:** `resetTemplateForAdmin` writes `def.defaults` (src/services/notifications/template-admin.service.ts:342) and not the copy of the kind, `defaultsByKind`, which the boot sync (events/sync.ts:87) and the send (render/resolve-template.ts:49) use. After a reset an SMS or an inbox row reads as the mail's HTML, until the next boot, when the sync finds it uncustomised and writes the right copy.
4. **Found:** a test send carries no patterns and ignores `smsForm`, test-send.service.ts:215.
5. **Found:** a marketing template without its unsubscribe variable is accepted by `PUT` and refused at each send, src/services/notifications/notify.ts:902.
6. **Found:** the audience of a saved text is not compared with the event's audiences.
7. **Found:** `test-send` of a skipped test names its transport `EMAIL_SMTP` whatever the kind (test-send.service.ts, `skip`).
8. A version history of texts is missing; a legal text is edited here by whoever may, and the old words are in no table.

## Operations told here

| Operation                                                                  | Journey | Scenario                                                                                                                         |
| -------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/notifications/events/{key}/templates/{channelKind}`            | J1, J2  | [scenario](../../endpoints/scenarios/admin-notifications/GET_admin_notifications_events_key_templates_channelKind.md)            |
| `PUT /admin/notifications/events/{key}/templates/{channelKind}`            | J1, J2  | [scenario](../../endpoints/scenarios/admin-notifications/PUT_admin_notifications_events_key_templates_channelKind.md)            |
| `POST /admin/notifications/events/{key}/templates/{channelKind}/preview`   | J1, J2  | [scenario](../../endpoints/scenarios/admin-notifications/POST_admin_notifications_events_key_templates_channelKind_preview.md)   |
| `POST /admin/notifications/events/{key}/templates/{channelKind}/reset`     | J3      | [scenario](../../endpoints/scenarios/admin-notifications/POST_admin_notifications_events_key_templates_channelKind_reset.md)     |
| `POST /admin/notifications/events/{key}/templates/{channelKind}/test-send` | J1, J4  | [scenario](../../endpoints/scenarios/admin-notifications/POST_admin_notifications_events_key_templates_channelKind_test-send.md) |
