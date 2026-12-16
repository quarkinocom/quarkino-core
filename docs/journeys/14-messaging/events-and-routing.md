# Events and routing

The code announces events; nobody can add one in the panel. What an operator decides is whether an event speaks, through which channels, in which order, and with what form of SMS.

## Who, and what must be true first

- **Operator** "System > Notifications", tab "Events": `notifications.list` / `.view`; `.edit` for switches, order and removing a step; `.create` for adding a step and for the event test.
- Events of modules that are not composed are not listed, and answer 404.

## The map

```mermaid
flowchart TD
  N["notify(event)"] --> E{"Event on?"}
  E -->|"no"| X["Nothing is written"]
  E -->|"yes"| F{"Its feature on?"}
  F -->|"no"| L["A log line"]
  F -->|"yes"| R["For each audience and kind with a route"]
  R --> W{"Recipient: preference, consent, address"}
  W -->|"no"| S["SKIPPED, with the reason"]
  W -->|"yes"| K{"Kind's feature and kill switch"}
  K -->|"stopped"| S
  K -->|"free"| D["One delivery, QUEUED"]
  D --> P0["Step 0"]
  P0 -->|"could not"| P1["Step 1, and so on"]
  P1 -->|"none left"| FAIL["FAILED"]
```

**Audiences.** USER is the person it concerns. ADMIN is the operations desk: the addresses in `ops_notification_emails` of the organisation, else `lead_notification_emails`. **Steps.** A step bound to a channel means that one. An unbound step means every active channel of the kind that accepts the destination.

## Journeys

### J1. An operator reads what the instance says

1. `GET /admin/notifications/events/` (search by key or label, filters, sort, pages) → **groups**, not events, are paged: each with a localised label, `mandatory`, `marketing`, `digestWindowMinutes`, and its events with their routes.
2. They open one: `GET /admin/notifications/events/{key}` → variables, audiences, kinds it may use, `smsForm`, every step with its channel and position.

**Result.** The screen of switches.

**If, and else.** A row left from an event the code no longer has is shown under "platform". Unknown or not composed: 404 `notification.notification_event_not_found`. No search hit: empty groups, total 0. Labels come in the operator's language, or the default's.

**What else changes.** Nothing. **Order and time.** Reference data adds new events, on, at deployment. **Can it be taken back.** —

### J2. An operator silences an event, and wants it back

1. `PATCH /admin/notifications/events/{key}` `{isEnabled: false}` → 200.
2. Later `{isEnabled: true}`.

**Result.** While off: no message, no skip row, no inbox row, no count. It is as if the event had not happened.

**If, and else.**

| What is different                                 | Answer                                                                  | What the person sees           | What next                                                                     |
| ------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------------------- |
| An empty body                                     | 400                                                                     | —                              | —                                                                             |
| It is the sign-in code, or a password-reset event | 200: nothing refuses, though a **person** may not mute the same group   | Nothing                        | Nobody signs in by code until somebody remembers. The screen should ask twice |
| A marketing event                                 | 200; broadcasts of that class answer 409 `broadcast.class_switched_off` | In [broadcasts](broadcasts.md) | —                                                                             |
| A reminder's event                                | 200; occurrences are `SKIPPED` "no route delivered it…"                 | In [reminders](reminders.md)   | —                                                                             |
| Messages already queued                           | They go                                                                 | —                              | —                                                                             |
| What happened while it was off                    | Gone; nothing is caught up                                              | —                              | —                                                                             |
| `smsForm: pattern` with nothing bound             | 200                                                                     | Nothing; sends fail            | [Patterns](approved-patterns.md)                                              |
| Two operators                                     | Last write wins                                                         | —                              | —                                                                             |

**What else changes.** Audit `NotificationEventUpdate`, **without** the old or new value. **Order and time.** At the next `notify()`. **Can it be taken back.** The switch, not the silence.

### J3. An operator sends the order notice by SMS first and by mail when that fails

This needs care: kinds are **parallel** routes, steps are **fallbacks inside** one kind. "SMS, else mail" cannot be expressed; "both" or "gateway A, else gateway B" can.

1. Both: `PATCH /admin/notifications/events/{key}/channels/{channelKind}` for `sms` with `{audience: "USER", isEnabled: true}`, and the same for `email`.
2. Fix the first gateway: the same call with `channelId` (or `null` to unbind) and `position: 0`.
3. A second gateway: `POST …/channels/{channelKind}/steps` `{audience, channelId}` → it is appended.
4. The other way round: `PUT …/channels/{channelKind}/order` with **every** step id in the new order.
5. Away with it: `DELETE /admin/notifications/events/{key}/route-steps/{stepId}`.

**Result.** The worker starts at step 0; a refusal it may retry is retried there, a permanent one moves on, a channel with an open breaker or without any of the person's devices is passed over.

**If, and else.**

| What is different                          | Answer                                               | What the person sees                 | What next            |
| ------------------------------------------ | ---------------------------------------------------- | ------------------------------------ | -------------------- |
| Unknown kind                               | 400 `notification.channel_kind_unregistered`         | —                                    | —                    |
| The event never goes by that kind          | 400 `notification.event_channel_unsupported`         | The switch should not exist          | A code change        |
| No step at that audience and position      | 404 `notification.no_route_for_audience`             | —                                    | Reload               |
| The channel is gone, or of another kind    | 400 `notification.the_chosen_channel_does_not_exist` | —                                    | Another              |
| Already on the route                       | 400 `notification.route_step_already_present`        | —                                    | —                    |
| Only `audience` in the body                | 200, nothing changed, and an audit entry             | —                                    | —                    |
| An inactive channel is bound               | 200                                                  | A dead step                          | Activate it          |
| A partial list in the order                | 400 `notification.route_order_must_list_every_step`  | Somebody added a step meanwhile      | Reload, order again  |
| One id twice and one left out, same length | 500: it passes the check and meets the unique index  | —                                    | Reload               |
| Removing step 0                            | 400 `notification.route_primary_not_removable`       | "Switch it off, or reorder first"    | Reorder, then remove |
| Removing one twice, or another event's     | 404 `notification.route_step_not_found`              | Gone                                 | —                    |
| Two operators add at once                  | One is added, the other gets a 500 on the position   | —                                    | Again                |
| Switching off the last route               | 200, unguarded (a **channel** is guarded)            | The event is mute in that kind       | —                    |
| A step is off and has others behind it     | The route of that step is off; the others stay       | _unverified_ how the screen shows it | —                    |

**What else changes.** Audits Append, Remove and Reorder carry the whole route as it stands. **Order and time.** Jobs already queued keep the route they were enqueued with. **Can it be taken back.** Each step, by its opposite.

### J4. An operator asks "would this arrive?"

1. `POST /admin/notifications/events/{key}/test` → 200 `{ok, blockedBy, error}`. Variables are filled with `[name]`.

**Result.** The first reason that stops it, in the order the real send meets them: `event_disabled`, `feature_off`, `no_route`, `route_disabled`, the kind's `feature_off` or `kill_switch`, `channel_inactive`, `no_template`, `no_provider`; else it is sent to the operator's email (or their own chat).

**If, and else.** No email on the account: 400 `notification.the_acting_admin_has_no_email`. An event with several kinds: only the **first USER route** is tested, and which that is is not chosen. An SMS or inbox route: `ok: false, reason: unknown`, as in [channels](channels.md) J1. A button whose address is a variable: the sample `[url]` is no address, so 500. `blockedBy: null` with `ok: false` means it was tried and the transport said no.

**What else changes.** Audit. No delivery row. **Order and time.** Immediate, outside queue and rate. **Can it be taken back.** It really sends.

## Seen as a product

1. "Off means nothing at all is recorded" is right for storage and hard on support: six weeks later nobody can say why a customer heard nothing. The event's page should show "off since, by whom"; the audit entry should carry the value.
2. People will look for "SMS, else mail". Say beside the screen that kinds add up and steps replace each other, or build it: the wish is the commonest there is for sign-in codes.
3. Protect the mandatory groups in the panel as the person's own page does: a second confirmation that names what stops working.
4. **Found:** the event test refuses a disabled event in an English sentence where each sibling answers a message key, src/services/notifications/event-admin.service.ts:403.
5. **Found:** a repeated step id of the right length passes `reorderRouteForAdmin` (event-admin.service.ts:366) and ends as a 500 on the unique index; so do two appends at once (:325).
6. **Found:** the test renders outside its `try` (event-admin.service.ts:463): a template the contract refuses with sample values is a 500.
7. **Found:** the audit of an event's switch carries neither the old nor the new value, src/controllers/notifications/admin-notification-event.controller.ts:103.
8. **Found:** switching off an event or a route has no reachability guard; deactivating a channel with the same effect has one.
9. Open: should a disabled event be remembered as a counter ("42 not sent")?

## Operations told here

| Operation                                                             | Journey | Scenario                                                                                                                    |
| --------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/notifications/events/`                                    | J1      | [scenario](../../endpoints/scenarios/admin-notifications/GET_admin_notifications_events.md)                                 |
| `GET /admin/notifications/events/{key}`                               | J1      | [scenario](../../endpoints/scenarios/admin-notifications/GET_admin_notifications_events_key.md)                             |
| `PATCH /admin/notifications/events/{key}`                             | J2      | [scenario](../../endpoints/scenarios/admin-notifications/PATCH_admin_notifications_events_key.md)                           |
| `PATCH /admin/notifications/events/{key}/channels/{channelKind}`      | J3      | [scenario](../../endpoints/scenarios/admin-notifications/PATCH_admin_notifications_events_key_channels_channelKind.md)      |
| `POST /admin/notifications/events/{key}/channels/{channelKind}/steps` | J3      | [scenario](../../endpoints/scenarios/admin-notifications/POST_admin_notifications_events_key_channels_channelKind_steps.md) |
| `PUT /admin/notifications/events/{key}/channels/{channelKind}/order`  | J3      | [scenario](../../endpoints/scenarios/admin-notifications/PUT_admin_notifications_events_key_channels_channelKind_order.md)  |
| `DELETE /admin/notifications/events/{key}/route-steps/{stepId}`       | J3      | [scenario](../../endpoints/scenarios/admin-notifications/DELETE_admin_notifications_events_key_route-steps_stepId.md)       |
| `POST /admin/notifications/events/{key}/test`                         | J4      | [scenario](../../endpoints/scenarios/admin-notifications/POST_admin_notifications_events_key_test.md)                       |
