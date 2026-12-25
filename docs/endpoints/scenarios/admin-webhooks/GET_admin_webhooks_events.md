---
id: GET /admin/webhooks/events
auth: admin
feature: webhooks
permission: webhooks.view
test: test/endpoint/admin/webhooks.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Every domain event composed here with its description, `since`, stability and payload schema, and `webhook.test`, which nobody subscribes to. The same list is the API document's `webhooks`. The instance's only."
---

# GET /admin/webhooks/events — scenarios

- **Auth:** admin, `webhooks.view` (the capability `webhooks:manage`), acting for the instance
- **Feature:** `webhooks`, off by default: 404 while it is off
- **Test:** `test/endpoint/admin/webhooks.test.ts`

What a receiver can be sent (#1246 T7, W3): every event the enabled units compose, by key, with what
it states, the version that promises its payload, its stability, and the JSON Schema of the
envelope's `data`; and the test event an operator sends by hand, last, `subscribable: false`.

One list, published twice: here, for an operator choosing what to subscribe to, and as the API
document's own `webhooks` (OpenAPI 3.1), one `post` per event carrying the three Standard Webhooks
headers and the envelope. `spec:diff` reads each payload there as it reads a response: a property
gone or no longer always sent, or a new enum value, is a break; for an event not marked `stable`, it
is allowed in a minor release, as it is for an experimental operation.

No entry's `since` is above the API contract's version (#244, held by
`test/unit/webhook-catalogue-since.test.ts`). The list includes the events a shop's front end rebuilds
its pages on, each named in [`docs/webhooks.md`](../../../webhooks.md#the-events-a-storefront-rebuilds-on)
with its payload; their emitters are proved by their own integration tests, named in each event's
`contractTest`.

| #   | Given / When                                                      | Then                                                                                      | Class        |
| --- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------ |
| S1  | the instance as composed                                          | 200; each event once, with `since`, stability and schema; `webhook.test` last             | list         |
| S2  | every `subscribable` key                                          | a subscription naming them all is made; one naming `webhook.test` is 422                  | happy        |
| S3  | the API document                                                  | its `webhooks` are the same keys, each the envelope around the same schema, three headers | round-trip   |
| S4  | no cookie; a customer; an operator without the capability         | 401; 403; 403; no table changed                                                           | unauth       |
| S5  | the capability and no step-up                                     | 200: a read asks for none                                                                 | forbidden    |
| S6  | 🔒 a tenant's operator holding the capability in its organisation | 403 `webhook.subscriptions_are_the_instances`; with `:all_orgs`, 200                      | ownership    |
| S7  | the feature off                                                   | 404                                                                                       | feature-gate |
