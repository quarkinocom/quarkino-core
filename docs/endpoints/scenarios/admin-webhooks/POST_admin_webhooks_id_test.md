---
id: POST /admin/webhooks/{id}/test
auth: admin
feature: webhooks
permission: webhooks.edit
test: test/endpoint/admin/webhooks.test.ts
dependsOn:
  - POST /admin/webhooks/
settings: []
i18n: n/a
notes: "Sends `webhook.test`, data `{ subscriptionId }`, with an event id of its own: a delivery like any other, logged and retried. 409 while the subscription is off. Fresh step-up; the instance's only."
---

# POST /admin/webhooks/{id}/test — scenarios

- **Auth:** admin, `webhooks.edit` (the capability `webhooks:manage`), **plus an unconditional
  fresh step-up**, acting for the instance
- **Feature:** `webhooks`
- **Test:** `test/endpoint/admin/webhooks.test.ts`

Tries a subscription (#1246 T6, W9). The event `webhook.test` is declared by no unit and subscribed
to by nobody; its data names the subscription and nothing else. It is a delivery like any other: in
the subscription's log, signed by the same rules, tried again on failure, and its failures count
toward switching the subscription off, as a real event's would. Each test is an event of its own,
with a new `webhook-id`.

| #   | Given / When                                                      | Then                                                                                 | Class      |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------- |
| S1  | a subscription that is on                                         | 202; a `PENDING` delivery of `webhook.test`; one send queued as `webhook-<delivery>` | happy      |
| S2  | S1's row                                                          | its data is `{ subscriptionId }`; the audit entry names the host, delivery and event | round-trip |
| S3  | a second test                                                     | a new event id                                                                       | happy      |
| S4  | a subscription that is off                                        | 409 `webhook.subscription_disabled`; no table changed; nothing queued                | conflict   |
| S5  | an id longer than 64 characters                                   | 400                                                                                  | validation |
| S6  | an id nobody has                                                  | 404 `webhook.not_found`                                                              | notfound   |
| S7  | no cookie; a customer; an operator without the capability         | 401; 403; 403; no table changed                                                      | unauth     |
| S8  | the capability and a stale step-up                                | 403 `STEP_UP_REQUIRED`; no table changed                                             | forbidden  |
| S9  | 🔒 a tenant's operator holding the capability in its organisation | 403 `webhook.subscriptions_are_the_instances`; with `:all_orgs`, served              | ownership  |
