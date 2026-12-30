# Approved patterns

Some SMS gateways send codes only in a text approved beforehand: the operator registers "Your code is {code}" at the gateway, gets a pattern id, and the instance sends the id with the values. A pattern here binds one event, audience and language to such an id on one channel.

## Who, and what must be true first

- **A channel's patterns are read, set and removed only by an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`.
- **Operator** with `notifications.view` (read), `.edit` (bind, unbind).
- The channel is of a provider that sends patterns. Others answer 409.
- The text was approved at the gateway, in the gateway's own panel.

**The events that ship as a pattern.** Besides the sign-in code (`auth.otp_code_sms`), the order
and stock texts are seeded `smsForm: pattern`: `order.confirmation`, `order.edited`,
`order.handed_to_courier`, `order.shipped`, `order.out_for_delivery`, `order.delivered`,
`order.cancelled`, `order.state_changed`, `order.withdrawal`, `order.placed`, `order.refunded`,
`claim.raised`, `claim.received`, `claim.finalised`, `claim.rejected`, `timeline.node_confirmed`,
`reservation.expiring` and `inventory.back_in_stock` (their text route is seeded off). Switched on with nothing bound, each text
is a `FAILED` delivery whose error names the reason, never free text and never a silent skip. The
variables each one offers a parameter are listed on the panel's notifications screen
([screens.md](../../admin-panel/screens.md#notifications)).

## The map

```mermaid
flowchart LR
  GW["Pattern approved at the gateway"] --> BIND["PUT patterns: event, audience, locale"]
  BIND --> CHECK{"The gateway is asked"}
  CHECK -->|"approved, same parameters"| OK["Saved, usable"]
  CHECK -->|"unknown, or other parameters"| NO["422, nothing saved"]
  CHECK -->|"unreachable"| BLIND["Saved, check null"]
  CHECK -->|"not approved yet"| WAIT["Saved, usable false"]
  OK --> SEND["Message of that event"]
```

## Journeys

### J1. An operator binds the sign-in code to its approved text

**Where they are.** The channel's page, tab "Approved texts".

1. `GET /admin/notifications/channels/{id}/patterns` → the bindings, and how this provider passes values: `params: named` (by name) or `positional` (by order).
2. They choose the event, the audience, the language, type the pattern id, and say which variable of the event fills which parameter.
3. `PUT /admin/notifications/channels/{id}/patterns` → 200 with the binding and `check: {usable, …}` as the gateway answered just now.
4. In [events](events-and-routing.md) they set the event's `smsForm`: `pattern` (send nothing else), `text`, or `either`.

**Result.** The event's SMS leaves as that pattern wherever this channel carries it. Each value is what a person reads in the binding's language: `۸۴۰٬۰۰۰ تومان`, a date in the instance's calendar, "not given" for a tracking code the order lacks. None is empty: a value with nothing to say is `-`.

**If, and else.**

| What is different                                   | Answer                                                      | What the person sees               | What next                                                |
| --------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------- |
| This provider sends no patterns                     | 409 `notification.channel_sends_no_patterns`                | The tab should not be there        | —                                                        |
| Unknown event                                       | 404 `notification.notification_event_not_found`             | —                                  | —                                                        |
| The event has no SMS                                | 422 `notification.pattern_event_has_no_sms` on `eventKey`   | Under the event                    | Another event                                            |
| The event never goes to that audience               | 422 `notification.pattern_audience_not_of_event`            | —                                  | —                                                        |
| Language not enabled                                | 422 `notification.pattern_locale_not_enabled`               | —                                  | Enable it first                                          |
| A variable the event does not declare               | 422 `notification.pattern_args_undeclared`                  | The undeclared ones                | Choose from the event's list                             |
| One parameter given twice                           | 422 `notification.pattern_params_repeated`                  | —                                  | —                                                        |
| The gateway does not know the id                    | 422 `notification.pattern_unknown_at_gateway`               | A typing error, or another account | —                                                        |
| Its parameters are other ones                       | 422 `notification.pattern_params_mismatch`                  | Expected against given             | —                                                        |
| The gateway does not answer                         | 200, saved, `check: null`                                   | "Not checked"                      | Verify later by saving again; there is no separate check |
| Approved is still pending                           | 200, saved, `usable: false`                                 | A warning                          | Sends are refused by the gateway until it is approved    |
| `smsForm: pattern`, nothing bound for that language | Falls to the default language's binding; with none, refused | The customer gets no code          | Bind the default language first                          |
| Second click                                        | The same row: one per channel, event, audience and language | —                                  | —                                                        |

**What else changes.** Audit as a channel update. **Order and time.** Bind on **every** channel the event may take, before `smsForm: pattern`: the second gateway has its own ids. **Can it be taken back.** Rebind, or J2.

### J2. An operator removes a binding

1. `DELETE /admin/notifications/channels/{id}/patterns/{patternId}` → 204.

**Result.** That language falls back to the default's; without one, to the template's own pattern reference, then to free text where `smsForm` allows it.

**If, and else.** Another channel's id, or gone: 404 `notification.channel_pattern_not_found`. An event on `pattern` losing its last binding for that audience, on any channel and in any language: 409 `notification.pattern_last_of_pattern_event` (F-537); switch the event's `smsForm` first, or bind another. Removing the last binding of one language while another language keeps one is not refused, and that language falls back as told above. Empty list: the tab says what a pattern is and where it is registered.

**What else changes.** Audit. **Order and time.** Messages already enqueued carry what they were rendered with. **Can it be taken back.** By binding again.

## Seen as a product

1. Checking at the gateway while the operator still looks at the form is the best moment there is. Offer "check again" for `check: null`; today it is a second save.
2. A matrix event × language × channel with a mark where a needed pattern is missing would prevent the only serious mistake here: a sign-in code that cannot be sent in one language.
3. **Fixed (F-537):** unbinding the last pattern of an event whose form is `pattern` is refused, 409 `notification.pattern_last_of_pattern_event` (`src/services/notifications/patterns/pattern-admin.service.ts` `unbindChannelPattern`).
4. **Fixed (F-538):** a test send by SMS carries the patterns the real send would, for the event's form (`src/services/notifications/test-send.service.ts`, `patternsForRoute`).
5. A pattern approved a year ago may be withdrawn at the gateway. Nothing asks again.

## Operations told here

| Operation                                                        | Journey | Scenario                                                                                                               |
| ---------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/notifications/channels/{id}/patterns`                | J1      | [scenario](../../endpoints/scenarios/admin-notifications/GET_admin_notifications_channels_id_patterns.md)              |
| `PUT /admin/notifications/channels/{id}/patterns`                | J1      | [scenario](../../endpoints/scenarios/admin-notifications/PUT_admin_notifications_channels_id_patterns.md)              |
| `DELETE /admin/notifications/channels/{id}/patterns/{patternId}` | J2      | [scenario](../../endpoints/scenarios/admin-notifications/DELETE_admin_notifications_channels_id_patterns_patternId.md) |
