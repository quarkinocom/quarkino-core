---
id: POST /admin/notifications/channels/{id}/test
auth: admin
feature: n/a
test: test/endpoint/admin/notification-channels.test.ts
dependsOn:
  - POST /admin/notifications/channels/
settings: []
i18n: n/a
notes: "AC 2 holds in both halves: the recipient comes from the session and cannot be moved by the request, and the send bypasses `notify` so no delivery row is written."
---

# POST /admin/notifications/channels/{id}/test — the test send

- **Auth:** admin (`notifications.process` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-channels.test.ts`

## The bundle's AC 2

> The test-send persists no delivery record for a real event and cannot send arbitrary content to an
> arbitrary address.

Both halves hold. Both are asserted rather than reasoned about, because both hold for reasons that a
future change could remove without looking like it was removing them.

## The address cannot be moved

`testChannelHandler` passes the acting operator (`request.adminUser`: id and email); the service picks the destination by the channel's KIND (F-239): an email channel gets the operator's email, a text their verified phone, a push their account (with a registered browser), an inbox test their account, a chat their subject at the identity provider. A kind the operator cannot be reached on is a localized 400; an operator with no email can test every kind but email. A text the render contract refuses is `{ok:false, error:"notification.test_render_refused"}`. The route declares **no body schema**, so
Fastify will accept a body and hand it to a handler that never reads it — the right outcome reached
by a path that leaves no evidence in the route definition. S1 posts `{to, subject, body}` and
asserts the message went to the session's address and that neither the supplied address nor the
supplied content appears anywhere in what the provider received.

Sabotaging the controller to prefer `request.body.to` reddens S1 and nothing else, which is what
makes S1 the guard rather than the route's silence about a body.

The content is hardcoded in the service, and where a gateway requires a pre-approved pattern the
render uses the reference the operator put on the channel — so even the pattern-approved path takes
its content from configuration and not from the request.

## No delivery record

The service calls `provider.send` directly rather than going through `notify`, so nothing reaches
the delivery ledger or the queue. S2 asserts both: no `NotificationDelivery` row, and no job added.
That keeps an operator's dry run out of the analytics an operator later reads.

## A provider failure is reported, not thrown

S3 asserts a rejected send comes back as `200 {ok: false}`. This endpoint's job is to tell an
operator whether their configuration works; a 500 would be the same information delivered as though
the instance were broken.

## Scenarios

| #   | Class       | Expect                                                                    |
| --- | ----------- | ------------------------------------------------------------------------- |
| S1  | happy · pii | 200 — the recipient comes from the session; a `to` in the body is ignored |
| S2  | round-trip  | 200 — no delivery record and no queued job                                |
| S3  | happy       | 200 — a provider failure is reported as `{ok: false}`                     |
| S4  | notfound    | 404 — an id that is not a channel                                         |
| S5  | forbidden   | 403 — an admin without `notifications:manage`, nothing sent               |
| S6  | unauth      | 401 — no cookie                                                           |
