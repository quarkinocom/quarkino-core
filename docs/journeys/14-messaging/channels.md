# Channels

A channel is one configured account at one transport: this mail relay, that SMS gateway, the push keys, a chat bot, the inbox. Nothing outside can be told anything until one exists, is active and is proved. The inbox needs no account anywhere, so an install makes its channel ("In-app inbox"), switched on; an instance upgraded from a release without it gets it switched off, and nothing new is sent until an operator switches it on (#210); the mail relay's is made where `SMTP_HOST` is set.

## Who, and what must be true first

- **A channel is read, made, changed, checked and tested only by an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`. A channel shows the account it sends from and how everybody's messages fared. The provider list, and which messages are sent (events, texts, reminders), stay open to read.
- **Operator** "System > Notifications", tab "Channels": `notifications.list` / `.view` to read (`.list` for the provider list too), `.create` to add and to **verify**, `.edit`, `.destroy`, and `.process` to **test** (it really sends).
- The module that brings the provider must be composed. A row of one that is not stays listed with `available: false`, its kind shown as `email` and no form.
- SMS, push and chat need their feature on ([features](../04-instance/features.md)) before a channel of them can be created. Email and inbox need none.
- For a chat test, the operator must have linked their own identity at that messenger ([identities](../01-access/identities-and-hand-off.md)).

## The map

```mermaid
stateDiagram-v2
  [*] --> Active: "POST, config accepted"
  Active --> Proved: "verify answers ok"
  Proved --> Tested: "a test arrived"
  Active --> Off: "isActive false, unless it is the last way for an event"
  Off --> Active: "isActive true"
  Off --> [*]: "DELETE"
  Active --> [*]: "DELETE, same guard"
  state Active {
    [*] --> closed
    closed --> open: "5 failures in a row"
    open --> probing: "300 s later"
    probing --> closed: "one success"
    probing --> open: "a failure"
  }
```

## Journeys

### J1. An operator connects the mail relay on the first day

**Where they are.** An empty list but for what reference data put there.

1. `GET /admin/notifications/channels/` → `{channels}`: every channel, each with its own provider's `configFields`. It does not list the providers a new channel may use [src/controllers/notifications/admin-notification-channel.controller.ts:40-42].
2. "Add channel" → `GET /admin/notifications/providers/` → `{channels: [{kind, limits, featureOff, providers: [{type, kind, labelKey, localizedLabel, configFields}]}]}`: per channel kind, every provider a composed module registers, and the kinds that have none left out. Each field says `name`, `labelKey`, `type`, `kind` (`text`, `secret`, `number`, `boolean`, `select`), `required`, `secret`, `identity`, `systemOwned`, `scopesSecret`, and where it has them `min`, `max`, `options`, `pattern` (the source of the expression the save checks) and `patternMessageKey`, `default` (what a new form starts with, such as port 587; a save fills in nothing), `multiline` (a key of several lines) and `currencyKey` (the amount is in minor units of the currency that field holds). `limits` says what the render path enforces per kind: for SMS the body cut and what one part holds, for chat the buttons and their data, `null` where nothing is enforced. Not paginated: the list is the code's. The screen draws its form from it; it does not know providers by name.
3. Kind email: host, port, user, password (secret), sender address, sender name, reply-to. Sender name and reply-to style fields marked `identity` may be given per language.
4. `POST /admin/notifications/channels/` → 201 with the config masked: `hasPassword: true` and no password.
5. "Check connection": `POST /admin/notifications/channels/{id}/verify` → 200 `{ok: true}`. It logs in; it sends nothing.
6. "Send me a test": `POST /admin/notifications/channels/{id}/test` → 200 `{ok: true}`, and a fixed "this is a test" message is in their own mailbox. A channel of another kind sends it where the operator is reached on that kind: their verified phone, their account's inbox, their registered browser, their linked chat.
7. "Make default": `PATCH /admin/notifications/channels/{id}` `{isDefault: true}`; the previous default of that type loses the mark in the same write.

**Result.** Events with an unbound email step go through it ([routing](events-and-routing.md)).

**If, and else.**

| What is different                                             | Answer                                                                                                                                    | What the person sees                                                        | What next                                                                                                       |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| A kind whose feature is off, in the provider list             | Listed with `featureOff`, the feature's key; null where nothing stops the kind (#210) [src/services/notifications/providers/catalogue.ts] | "Switch on ... first", and no form                                          | Switch the feature on ([features](../04-instance/features.md))                                                  |
| The inbox                                                     | Its provider has no `configFields`: `config: {}` is accepted (#210)                                                                       | Only a name to fill in                                                      | The install makes this channel, so it is needed only after that one was deleted                                 |
| A module that brings a provider is not composed               | Its provider is absent from the list; a kind with no provider at all is left out                                                          | No such choice                                                              | A deployment                                                                                                    |
| No `notifications.list`                                       | Provider list: 403                                                                                                                        | No "Add channel"                                                            | Ask                                                                                                             |
| The name is taken                                             | 409 `notification.a_notification_channel_with_this_name`                                                                                  | Under the name                                                              | Another name                                                                                                    |
| Unknown type                                                  | 400 `notification.channel_type_unregistered`                                                                                              | —                                                                           | The module is not composed; a deployment                                                                        |
| The kind's feature is off                                     | 400 `notification.channel_kind_feature_off`                                                                                               | "Switch on SMS first"                                                       | A link to features; someone else's right, perhaps                                                               |
| A field missing, malformed, unknown, or the system's own      | 422 `notification.channel_config_invalid`, `details.fields.<field>` with `validation.required`, `.pattern`, `.system_owned` and so on     | Red under each field, all at once                                           | Correct; for a language's identity the path is `identities.<locale>.<field>`                                    |
| Destination list not `*` or `+` and up to six digits          | 400 from the schema (at most 50 entries)                                                                                                  | —                                                                           | —                                                                                                               |
| Verify: wrong password                                        | 200 `{ok: false, reason: "auth", error, correlationId}`                                                                                   | A localised sentence, and the id for the server log                         | Correct and repeat. The relay's own words are in the log only                                                   |
| Verify: host unreachable / slow / no                          | 200, `reason` `connection` / `timeout` / `refused` / `unknown`                                                                            | Same                                                                        | —                                                                                                               |
| Provider not composed                                         | 200 `{ok: false, blockedBy: "no_provider"}`                                                                                               | "Not available here"                                                        | **Dead end** until a deployment                                                                                 |
| Kill switch on, SMS or push                                   | Test: 200 `blockedBy: "kill_switch"`; feature off: `"feature_off"`                                                                        | Told apart from a failure                                                   | Settings / features                                                                                             |
| The operator's account has no email, email channel            | Test: 400 `notification.the_acting_admin_has_no_email`; only an email test needs one (F-542)                                              | "Add an email to your account"                                              | Add an email to the account                                                                                     |
| SMS test, no verified phone; push test, no registered browser | Test: 400 `notification.test_send_phone_unverified` / `notification.test_send_no_push_device` (F-239)                                     | Why                                                                         | Verify the phone, or allow notifications in the browser                                                         |
| The provider's contract refuses the test text                 | Test: 200 `{ok: false, error: "notification.test_render_refused"}` (F-239)                                                                | "This gateway cannot send a free test text"                                 | A pattern-only gateway: test through [an event](events-and-routing.md) bound to a pattern                       |
| Chat, no linked identity                                      | 400 `notification.test_no_chat_identity`                                                                                                  | That the messenger's own bot or app links an account, and no page here does | By design: a project's module links it ([identities](../01-access/identities-and-hand-off.md)). Offer no button |
| Operator holds `notifications:author`                         | Test: 403                                                                                                                                 | Hide the button                                                             | Verify still works                                                                                              |
| Session gone                                                  | 401                                                                                                                                       | Sign in; the form is the screen's to keep                                   | —                                                                                                               |
| Second click on "Save"                                        | 409 on the name; two at the same instant may answer 500 once                                                                              | One channel                                                                 | —                                                                                                               |
| Network lost after Save                                       | Unknown                                                                                                                                   | Reload the list before sending again                                        | —                                                                                                               |

**What else changes.** Audit `NotificationChannelCreate`, `…Update`, `…Test` with the name and never the config. Verify is not audited. A test writes no delivery row, takes no rate slot and is absent from the usage figures, although an SMS test is billed.

**Order and time.** The provider list is read when the form opens; it changes only with a deployment. Create, verify, test, then bind. A new channel is active at once: unbound steps of its kind may use it seconds after step 4, before it was proved. Create it, verify it, and only then give it the destinations or the default mark.

**Can it be taken back.** Switch off or delete (J4, J5).

### J2. An operator adds an SMS gateway for one country and keeps another for the rest

1. `GET /admin/notifications/channels/` → the first gateway, default, `destinationMatch` empty (every number).
2. `POST /admin/notifications/channels/` with `destinationMatch: ["+49"]` and its own price and currency per message. A gateway that only sends approved texts also needs [patterns](approved-patterns.md).
3. `PATCH /admin/notifications/channels/{id}` on the first: `destinationMatch: ["*"]`, or a list of its own.

**Result.** A number beginning +49 is tried at the channel that matches it; the rest at the other. `*` matches all. When no channel of the kind matches, the default of the kind is the last resort [src/services/notifications/notify.ts].

**If, and else.**

| What is different                           | Answer                                          | What the person sees         | What next                                                                             |
| ------------------------------------------- | ----------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------- |
| Both narrowed so that some country has none | 200: nothing compares the lists with the routes | Nothing                      | Those people are skipped; only the log tells                                          |
| The price left empty                        | Accepted where the field is optional            | Estimates show "unknown"     | Fill it in before a broadcast                                                         |
| Two gateways in two currencies              | Accepted                                        | Usage is summed per currency | The spend alert watches `notifications_usage_currency` only (_unverified_ for others) |

**What else changes.** Audit. **Order and time.** In-flight jobs carry the channel list they were enqueued with. **Can it be taken back.** Yes, by editing.

### J3. The password at the relay changes

1. `GET /admin/notifications/channels/{id}` → the masked config.
2. They type the new password only: `PATCH` with `config: {password: "…"}`. Fields left out keep their stored value; an empty secret means "keep" too.
3. Verify, test.

**Result.** The next message uses it. A breaker that had opened closes after its next probe.

**If, and else.**

| What is different                                                      | Answer                                                                                                                                               | What the person sees      | What next                                                                        |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------- |
| They change the **host** or the **user**, and leave the password alone | 422 `notification.channel_rebind_needs_secret`                                                                                                       | "Type the password again" | By design: otherwise an editor could point a stored password at their own server |
| The account id of an SMS gateway, or the dialect of a bot              | Same, for **every** stored secret of the channel                                                                                                     | Same                      | —                                                                                |
| Clearing an optional field                                             | `null`, or an empty string for a text field, clears an optional non-secret field and removes its key; for a required field 422 `validation.required` | —                         | —                                                                                |
| Two operators edit                                                     | Last write wins; no version is asked                                                                                                                 | Nothing                   | Read again                                                                       |
| Not there any more                                                     | 404 `notification.notification_channel_not_found`                                                                                                    | —                         | Back to the list                                                                 |

**What else changes.** Fields the system owns (a bot's webhook secret) are dropped when the channel is re-pointed; the bot's [webhook](chat-bots.md) must be set again. **Order and time.** Read per send; no restart. **Can it be taken back.** Only by typing the old secret again.

### J4. The relay is down at night

1. Sends fail; after `notifications_breaker_threshold` in a row the breaker opens and `notification.channel_down` is sent once to the operations addresses, through whatever channel still works.
2. While open, the worker passes the channel over and tries the next step of the route; with no other, the message is put off and not burned.
3. After the cooldown one message is let through as a probe.
4. In the morning `GET /admin/notifications/channels/{id}` → `health: {state, consecutiveOutages, cooldownUntil, lastError, successRate}` and `deliveryHealth`.

**Result.** It heals by itself; the operator reads what happened.

**If, and else.** The only channel of the kind: the alert about the mail relay goes by mail and is stuck with the rest; a second kind on that event is what saves it. `degraded` means the gateway accepts and its receipts say no: the breaker does not open for that. `unreported`: this gateway never says. `lastError` is a message key (`notification.provider_failed_*`) or a sanitised code, never the transport's own words (F-544).

**What else changes.** Attempts on each [delivery](delivery-log-and-tracking.md). **Order and time.** The state is the instance's, not a worker's. **Can it be taken back.** No button closes a breaker; only a success does.

### J5. An operator retires a channel

1. `PATCH` `{isActive: false}`, or `DELETE /admin/notifications/channels/{id}` after a confirmation → 200 / 204.

**Result.** Not offered any more. Deleting takes its patterns and health along; its name on old attempts is emptied, the attempts stay.

**If, and else.**

| What is different                                | Answer                                                           | What the person sees | What next                               |
| ------------------------------------------------ | ---------------------------------------------------------------- | -------------------- | --------------------------------------- |
| Some enabled event could reach nobody without it | 409 `notification.channel_last_reachable_deactivate` / `_delete` | The events named     | Add another, or switch those events off |
| Other steps were bound to it: deleting           | The steps become unbound: any active channel of the kind         | They move silently   | Look at the routes                      |
| Other steps were bound to it: deactivating       | The step stays and is dead                                       | Nothing              | Same                                    |
| It was the default                               | Allowed if the events stay reachable                             | No default remains   | Choose one                              |
| A draft broadcast uses it                        | Its send answers 422 `broadcast.channel_unusable`                | Later                | [Broadcasts](broadcasts.md)             |
| Messages waiting in the queue                    | Passed to the next channel, or failed                            | —                    | —                                       |
| Second click on delete                           | 404                                                              | Gone                 | —                                       |

**What else changes.** Audit; deletion's entry carries no name. **Order and time.** The guard is a simulation over today's routes; two operators removing the last two at once can both pass. **Can it be taken back.** Activation yes; a deleted one is typed in again, secrets included.

## Seen as a product

1. The form from `configFields`, the masked secrets and the "re-type the secret when you re-point" rule are right. Say why in the screen, or it reads as a bug.
2. Verify is free and cannot embarrass; test is not. Put verify first and automatic after each save.
3. **Fixed (F-239, #259):** the channel test and the event test go to the operator's destination of the channel's kind (`testDestinationFor`, `src/services/notifications/channel-admin.service.ts`), and a refused render is an answer: `{ok: false, error: "notification.test_render_refused"}` for a channel, 422 `notification.test_template_refused` for an event.
4. **Fixed (F-542):** only an email test needs the operator's email (`testDestinationFor`, channel-admin.service.ts).
5. A pattern-only gateway still cannot be tested here: `testPatternRef` is read from the channel's config and no provider declares it, so the render refuses and the answer is `test_render_refused` (channel-admin.service.ts, `testChannelForAdmin`).
6. **Fixed (F-647):** the route's summary says deletion is blocked while the channel is the only route of an event (`src/routes/admin/notification-channels.routes.ts:135`).
7. **Fixed (F-543):** `effectiveLimitsFor` reads the kind's own override (`notifications_channel_*_<kind>`) first, then the one for every kind (`src/services/notifications/limits.ts`).
8. **Fixed (F-544):** `health.lastError` is a message key or a sanitised code (`failureReasonOf`, `src/services/notifications/channel-health.service.ts`).
9. Switching an event off, narrowing a destination list and switching a route step off can each make an event unreachable and none is guarded as deactivating a channel is. A "who can be reached by what" view would answer it.
10. Open: should a test count as usage? It is billed by the gateway.
11. **Fixed (#210):** the provider list says per kind whether its feature is off (`featureOff`), names each provider in the reader's language (`localizedLabel`), and the inbox it always offered can be created.

## Operations told here

| Operation                                        | Journey        | Scenario                                                                                                 |
| ------------------------------------------------ | -------------- | -------------------------------------------------------------------------------------------------------- |
| `GET /admin/notifications/channels/`             | J1, J2         | [scenario](../../endpoints/scenarios/admin-notifications/GET_admin_notifications_channels.md)            |
| `POST /admin/notifications/channels/`            | J1, J2         | [scenario](../../endpoints/scenarios/admin-notifications/POST_admin_notifications_channels.md)           |
| `GET /admin/notifications/providers/`            | J1             | [scenario](../../endpoints/scenarios/admin-notifications/GET_admin_notifications_providers.md)           |
| `GET /admin/notifications/channels/{id}`         | J3, J4         | [scenario](../../endpoints/scenarios/admin-notifications/GET_admin_notifications_channels_id.md)         |
| `PATCH /admin/notifications/channels/{id}`       | J1, J2, J3, J5 | [scenario](../../endpoints/scenarios/admin-notifications/PATCH_admin_notifications_channels_id.md)       |
| `DELETE /admin/notifications/channels/{id}`      | J5             | [scenario](../../endpoints/scenarios/admin-notifications/DELETE_admin_notifications_channels_id.md)      |
| `POST /admin/notifications/channels/{id}/verify` | J1, J3         | [scenario](../../endpoints/scenarios/admin-notifications/POST_admin_notifications_channels_id_verify.md) |
| `POST /admin/notifications/channels/{id}/test`   | J1, J3         | [scenario](../../endpoints/scenarios/admin-notifications/POST_admin_notifications_channels_id_test.md)   |
