---
id: PUT /admin/notifications/channels/{id}/patterns
auth: admin
feature: n/a
test: test/endpoint/admin/notification-channel-patterns.test.ts
dependsOn:
  - POST /admin/notifications/channels/
settings: []
i18n: n/a
notes: "the gateway is asked about the pattern at save where it can be; unreachable is saved unchecked, unknown is refused"
perf:
  notBenchable: "a save calls the gateway's own API to check the pattern, so a load test would measure a third party or a double of it"
---

# PUT /admin/notifications/channels/{id}/patterns — bind an approved pattern

- **Auth:** admin (`notifications.edit` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-channel-patterns.test.ts`

## What is bound, and what is not kept here

A pattern's text is written and approved in the gateway's own panel, under the account the channel
holds. So its code belongs to the channel, per event, audience and language, and that is the key:
binding the same four again replaces what was there. What is kept is the code and an ordered list
of `{ param, variable }`: the gateway's own placeholder name and the event variable that feeds it.
The two names are never assumed to agree (a text approved as `%verification-code%` is fed the
event's `code`), and the one list serves a gateway that takes values by name and one that takes
them by position.

## The gateway is asked, where it can be

A provider that can describe its patterns is asked at save. A code it does not know is 422
`notification.pattern_unknown_at_gateway`, and parameters that are not the pattern's are 422
`notification.pattern_params_mismatch`, naming the pattern's. A pattern not approved yet is bound
and `check.usable` is false. A gateway that cannot be reached is not a refusal: the binding is
saved and `check` is null.

Refused before the gateway is asked anything: a variable the event does not declare, a parameter
named twice, an event with no SMS kind, an audience the event does not have, a language not enabled.

| #   | Given / When                                                   | Then                                                                                       | Class              |
| --- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------ |
| S1  | an approved pattern and its two parameters                     | 200; the row exists; `check` is `usable: true`; the gateway was asked about this code      | happy              |
| S2  | the same event, audience and language again, another code      | 200; one row, the new code                                                                 | round-trip         |
| S3  | a pattern the gateway says is pending                          | 200; `check.usable` false                                                                  | happy              |
| S4  | the gateway answers 503                                        | 200; `check` null                                                                          | happy              |
| S5  | a code the gateway does not know                               | 422 `notification.pattern_unknown_at_gateway`; nothing stored                              | validation         |
| S6  | parameters that are not the pattern's                          | 422 `notification.pattern_params_mismatch`, naming the pattern's                           | validation         |
| S7  | an undeclared variable; a parameter named twice                | 422, and the gateway is not asked                                                          | validation         |
| S8  | an event with no SMS kind; a wrong audience; a language not on | 422, each with its own key                                                                 | validation         |
| S9  | no such channel; no such event; a gateway with no patterns     | 404, 404, 409 `notification.channel_sends_no_patterns`                                     | notfound           |
| S10 | nobody; an operator without `notifications:manage`             | 401; 403                                                                                   | unauth · forbidden |
| S11 | ownership                                                      | n/a: a channel is the instance's, not an organisation's or a person's (`scoped-tables.ts`) | ownership          |
