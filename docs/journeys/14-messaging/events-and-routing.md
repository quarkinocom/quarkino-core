# Events and routing

The code announces events; nobody can add one in the panel. What an operator decides is whether an event speaks, through which channels, in which order, and with what form of SMS.

## Who, and what must be true first

- **Changing an event or its route, and testing it, is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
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

1. `GET /admin/notifications/events/` (search by key or label, filters, sort, pages) → **groups**, not events, are paged: each with a localised label, `mandatory`, `marketing`, `digestWindowMinutes`, and its events with their routes. Each event's `label` is in their language too, with its `labelKey` (#20 D14), and so is its `description`, which says what sends it and who receives it, with `descriptionKey` (#212). A group has `labelKey` and `descriptionKey`, and an event carries its group's name as `groupLabel` for a page that shows it alone. The search matches the English label.
2. They open one: `GET /admin/notifications/events/{key}` → its name in their language, variables (with `variableInfo`: label key and example of each), audiences, kinds it may use, `smsForm`, every step with its channel and position.

**Result.** The screen of switches.

**If, and else.** A row left from an event the code no longer has is shown under "platform". Unknown or not composed: 404 `notification.notification_event_not_found`. No search hit: empty groups, total 0. Labels come in the operator's language, or the default's.

**What else changes.** Nothing. **Order and time.** Reference data adds new events, on, at deployment. **Can it be taken back.** —

### J2. An operator silences an event, and wants it back

1. `PATCH /admin/notifications/events/{key}` `{isEnabled: false}` → 200.
2. Later `{isEnabled: true}`.

**Result.** While off: no message, no skip row, no inbox row, no count. It is as if the event had not happened.

**If, and else.**

| What is different                                                  | Answer                                                                                                      | What the person sees              | What next                                 |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | --------------------------------- | ----------------------------------------- |
| An empty body                                                      | 400                                                                                                         | —                                 | —                                         |
| An event of a mandatory group (a sign-in code, a security notice)  | 409 `notification.event_mandatory_cannot_switch_off` (F-552); switching it on asks only for a route         | "This one cannot be switched off" | —                                         |
| A marketing event                                                  | 200; broadcasts of that class answer 409 `broadcast.class_switched_off`                                     | In [broadcasts](broadcasts.md)    | —                                         |
| A reminder's event                                                 | 200; occurrences are `SKIPPED` "no route delivered it…"                                                     | In [reminders](reminders.md)      | —                                         |
| Messages already queued                                            | They go                                                                                                     | —                                 | —                                         |
| Switching on an event that is off and has no enabled route (F-552) | 409 `notification.event_without_route_cannot_switch_on`, the event named; nothing in the request is written | "It would be on and reach nobody" | Enable a route first (J3), then the event |
| What happened while it was off                                     | Gone; nothing is caught up                                                                                  | —                                 | —                                         |
| `smsForm: pattern` with nothing bound                              | 200                                                                                                         | Nothing; sends fail               | [Patterns](approved-patterns.md)          |
| Two operators                                                      | Last write wins                                                                                             | —                                 | —                                         |

**What else changes.** Audit `NotificationEventUpdate` with `{ field: { before, after } }` for each field the request changed (F-649). **Order and time.** At the next `notify()`. **Can it be taken back.** The switch, not the silence.

### J3. An operator sends the order notice by SMS first and by mail when that fails

This needs care: kinds are **parallel** routes, steps are **fallbacks inside** one kind. "SMS, else mail" cannot be expressed; "both" or "gateway A, else gateway B" can.

1. Both: `PATCH /admin/notifications/events/{key}/channels/{channelKind}` for `sms` with `{audience: "USER", isEnabled: true}`, and the same for `email`.
2. Fix the first gateway: the same call with `channelId` (or `null` to unbind) and `position: 0`.
3. A second gateway: `POST …/channels/{channelKind}/steps` `{audience, channelId}` → it is appended.
4. The other way round: `PUT …/channels/{channelKind}/order` with **every** step id in the new order.
5. Away with it: `DELETE /admin/notifications/events/{key}/route-steps/{stepId}`.

**Result.** The worker starts at step 0; a refusal it may retry is retried there, a permanent one moves on, a channel with an open breaker or without any of the person's devices is passed over.

**If, and else.**

| What is different                                                                                            | Answer                                                                        | What the person sees                                | What next                                                                               |
| ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Unknown kind                                                                                                 | 400 `notification.channel_kind_unregistered`                                  | —                                                   | —                                                                                       |
| The event never goes by that kind                                                                            | 400 `notification.event_channel_unsupported`                                  | The switch should not exist                         | A code change                                                                           |
| No step at that audience and position                                                                        | 404 `notification.no_route_for_audience`                                      | —                                                   | Reload                                                                                  |
| The channel is gone, or of another kind                                                                      | 400 `notification.the_chosen_channel_does_not_exist`                          | —                                                   | Another                                                                                 |
| Already on the route                                                                                         | 400 `notification.route_step_already_present`                                 | —                                                   | —                                                                                       |
| Only `audience` in the body                                                                                  | 200, nothing changed, and an audit entry                                      | —                                                   | —                                                                                       |
| An inactive channel is bound                                                                                 | 200                                                                           | A dead step                                         | Activate it                                                                             |
| A partial list in the order                                                                                  | 400 `notification.route_order_must_list_every_step`                           | Somebody added a step meanwhile                     | Reload, order again                                                                     |
| One id twice and one left out, same length                                                                   | 422 `notification.route_order_duplicate_step` on `stepIds` (F-550)            | —                                                   | Reload                                                                                  |
| Removing step 0                                                                                              | 400 `notification.route_primary_not_removable`                                | "Switch it off, or reorder first"                   | Reorder, then remove                                                                    |
| Removing one twice, or another event's                                                                       | 404 `notification.route_step_not_found`                                       | Gone                                                | —                                                                                       |
| Two operators add at once                                                                                    | One is added, the other 409 `notification.route_changed_concurrently` (F-550) | —                                                   | Reload, again                                                                           |
| Switching off the last enabled route of an event that is on, or removing its last enabled step (F-552, #270) | 409 `notification.event_last_route_cannot_switch_off`, the event named        | "This would leave the event on and reaching nobody" | Enable another route first, or switch the event off (J2), unless its group is mandatory |
| Switching off the last route of an event that is off                                                         | 200; the event is then not switched on again without one (J2)                 | Nothing changes: it was off                         | —                                                                                       |
| A step is off and has others behind it                                                                       | The route of that step is off; the others stay                                | _unverified_ how the screen shows it                | —                                                                                       |

**What else changes.** Audits Append, Remove and Reorder carry the whole route as it stands. **Order and time.** Jobs already queued keep the route they were enqueued with. **Can it be taken back.** Each step, by its opposite.

### J4. An operator asks "would this arrive?"

1. `POST /admin/notifications/events/{key}/test` → 200 `{ok, blockedBy, error}`. With no body the server chooses the route; `{channelKind, audience}` names one (#358). Variables are filled with `[name]`.

**Result.** The first reason that stops it, in the order the real send meets them: `event_disabled`, `feature_off`, `no_route`, `route_disabled`, the kind's `feature_off` or `kill_switch`, `channel_inactive`, `no_template`, `no_provider`; else it is sent to the operator. An SMS route is tested with the event's pattern and `smsForm`, as the real send carries it (F-538).

**If, and else.** It goes to the operator where the route's kind reaches them, as the channel's test does (#259): their email, verified phone, account, registered browser or chat. Where it does not reach them: 400, `notification.the_acting_admin_has_no_email`, `notification.test_send_phone_unverified`, `notification.test_send_no_push_device` or `notification.test_no_chat_identity`. A disabled event: `{ok: false, blockedBy: "event_disabled", error: "notification.test_event_disabled"}` (F-648). An event with several kinds: with no body the first **USER route that is on** is tried (an administrator's only where there is no user's), and `channelKind`, `audience` or both name another; `USER` and `ADMIN` find a route for `BOTH` where that audience has none of its own, and `BOTH` names one; none like it is `no_route` (#358). A template the contract refuses with the sample values, a button whose address is the sample `[url]` among them: 422 `notification.test_template_refused` on `template` (F-551). `blockedBy: null` with `ok: false` means it was tried and the transport said no.

**What else changes.** Audit. No delivery row. **Order and time.** Immediate, outside queue and rate. **Can it be taken back.** It really sends.

## Seen as a product

1. "Off means nothing at all is recorded" is right for storage and hard on support: six weeks later nobody can say why a customer heard nothing. The event's page should show "off since, by whom"; the audit entry should carry the value.
2. People will look for "SMS, else mail". Say beside the screen that kinds add up and steps replace each other, or build it: the wish is the commonest there is for sign-in codes.
3. The mandatory groups are now protected by a 409 (F-552); the screen should still say beforehand what stops working.
4. **Fixed (F-648):** the event test answers a disabled event with the key `notification.test_event_disabled` (`src/services/notifications/event-admin.service.ts` `testEventForAdmin`).
5. **Fixed (F-550):** a repeated step id is 422 `notification.route_order_duplicate_step`, and the second of two concurrent appends is 409 `notification.route_changed_concurrently` (event-admin.service.ts).
6. **Fixed (F-551):** the render is inside the `try`; a template the contract refuses is 422 `notification.test_template_refused` (event-admin.service.ts `templateRefusal`).
7. **Fixed (F-649):** the audit of a patch carries `{ field: { before, after } }` (`src/controllers/notifications/admin-notification-event.controller.ts` `patchEvent`).
8. **Fixed (F-552):** an event of a mandatory group cannot be switched off (409, event-admin.service.ts `assertMandatoryEventStaysOn`), and no event that is on loses its last enabled route (409, `lastRoute`, #270) or is switched on without one (409, `switchEvent`), as deactivating a channel with the same effect is refused. Any other event may still be switched off: that is a plain choice.
9. **Fixed (F-239, #259):** the event test picks its destination by the route's kind, as the channel test does (`testDestinationFor`, `src/services/notifications/channel-admin.service.ts`).
10. Open: should a disabled event be remembered as a counter ("42 not sent")?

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
