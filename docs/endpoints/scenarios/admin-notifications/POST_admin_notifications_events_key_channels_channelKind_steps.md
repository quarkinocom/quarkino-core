---
id: POST /admin/notifications/events/{key}/channels/{channelKind}/steps
auth: admin
feature: "—"
test: test/endpoint/admin/notification-route-ordering.test.ts
dependsOn:
  - GET /admin/notifications/events/
settings: []
i18n: n/a
notes: "Appended, never inserted — position is part of the unique key. A duplicate channel is refused."
perf:
  notBenchable: "not idempotent — the second request is the duplicate refusal, not an append"
---

# POST /admin/notifications/events/{key}/channels/{channelKind}/steps — scenarios

- **Auth:** admin · **Permission:** `notifications.create`
- **Test:** `test/endpoint/admin/notification-route-ordering.test.ts`

## What a route step is

Since M41 T41.2a a route is a **list**, not a setting: a primary and its fallbacks, each naming an
already-configured channel. This endpoint puts one more on the end.

**Appended, never inserted.** Position is part of the row's unique key, so an insert would renumber
every step after it — and a renumber is a write to rows the operator did not mention, which is the
same hazard the reorder endpoint exists to avoid. The new step lands at `(last position ?? -1) + 1`.

🔴 **The route is never empty when this endpoint is called.** `syncNotificationEvents` upserts the
primary at position 0 for every declared kind and audience, binding **no channel** — which means
"the kind's default", the pre-M41 behaviour preserved. So the first append an operator ever makes
lands at position **1**, behind a primary they did not create. Measured, not assumed: the scenarios
below were first written against an empty route and every one of them failed on the seeded row.

## 🔴 The refusal an operator cannot read (a finding)

Two different mistakes produce **one message**. `addRouteStepForAdmin` refuses when the channel id
does not resolve **or** when it resolves to a channel of the wrong kind, and both throw
`notification.the_chosen_channel_does_not_exist`:

```ts
if (!channel || kindForType(channel.type) !== channelKind) {
  throw new BadRequestError({ messageKey: "notification.the_chosen_channel_does_not_exist" });
}
```

So an operator who pastes an SMS gateway's id under an email route is told the channel does not
exist, while they are looking at it in the channel list. The guard is correct and issue AC 4 is met —
the wrong kind **is** refused at save rather than at send — but the message describes the other
failure. S4 asserts the refusal and names this, so a future message-key split has a test waiting.

## 🔴 The permission split that is not one (a finding)

This endpoint is guarded by `notifications.create` while remove and reorder take
`notifications.edit`. Measured rather than assumed: both resolve to the single capability
`notifications:manage`, held by `developer` and `super_admin` and by none of `editor`,
`fulfillment` or `support`.

So no role can append a fallback without also being able to reorder or delete one. The three
permission strings are one grant, and the `forbidden` scenario is written against the capability
because that is the thing an actor can actually lack.

## Not applicable

`list` (this is a write), `locale`, `feature-gate`, `ratelimit` (the route inherits the admin tier
and states no bespoke ceiling), `pii` (the response is an event's routing configuration and carries
no person).

| #   | Given / When                                                    | Then                                                                                                                                                       | Class                 |
| --- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| S1  | a valid channel appended to an empty route, then a second one   | 200 both times; positions are 0 then 1, and the response lists them in that order                                                                          | happy + round-trip    |
| S2  | 🔴 the same channel appended twice                              | 400 `notification.route_step_already_present`; still one row — a duplicate offers one gateway the message twice before the fallback that would have worked | conflict              |
| S3  | an unknown event key, then a `channelKind` the event forbids    | 404 then 400 `notification.event_channel_unsupported`                                                                                                      | notfound + validation |
| S4  | 🔴 a channel of the WRONG KIND for this route                   | 400, refused at save and not at send — and the message is the same one a missing channel gets                                                              | validation            |
| S5  | a body with no `channelId`, then an `audience` outside the enum | 400 both times with `details.fields` naming the field, and no row is written                                                                               | validation            |
| S6  | an admin without `notifications:manage`                         | 403, and the route is unchanged                                                                                                                            | forbidden             |
| S7  | no cookie, then a garbage token                                 | 401 both times, and no row is written                                                                                                                      | unauth                |
| S8  | the audit row the append wrote                                  | one row: actor, event key, `notification_event.route_append`, and the resulting order with the appended step's own channel on it (#765)                    | round-trip            |
