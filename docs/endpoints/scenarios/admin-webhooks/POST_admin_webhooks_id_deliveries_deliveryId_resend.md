---
id: POST /admin/webhooks/{id}/deliveries/{deliveryId}/resend
auth: admin
feature: webhooks
permission: webhooks.edit
test: test/endpoint/admin/webhooks.test.ts
dependsOn:
  - GET /admin/webhooks/{id}/deliveries
settings: []
i18n: n/a
notes: "Puts a delivered or failed delivery back for a new round: the same event id, ten attempts, a job of its own. 409 while it is pending or its subscription is off. Fresh step-up; the instance's only."
---

# POST /admin/webhooks/{id}/deliveries/{deliveryId}/resend — scenarios

- **Auth:** admin, `webhooks.edit` (the capability `webhooks:manage`), **plus an unconditional
  fresh step-up**, acting for the instance
- **Feature:** `webhooks`
- **Test:** `test/endpoint/admin/webhooks.test.ts`

Sends one delivery again (#1246 T6, W9). The event and its `webhook-id` are the same, so a receiver
that had it dedupes (W2); the timestamp and signature are new on the attempt. The row goes back to
`PENDING` with its attempts at nought and `resends` one more, and its send goes on the queue under
the job id `webhook-<delivery>-r<resends>`, so it is a new job and not the old one's duplicate. If
the queue is unreachable, the sweep finds the row due.

The write asks and answers in one statement: the row is put back only while it is delivered or
failed and its subscription on. Of two operators re-sending at once, one is told it is pending.

| #   | Given / When                                                      | Then                                                                                     | Class      |
| --- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------- |
| S1  | a failed delivery                                                 | 202; `PENDING`, `attempts: 0`, `resends: 1`; one send queued as `webhook-<id>-r1`        | happy      |
| S2  | S1                                                                | the audit entry names the host, the delivery, its event and `resends`; never the payload | round-trip |
| S3  | S1, re-sent again at once                                         | 409 `webhook.delivery_pending`; no table changed; nothing more queued                    | conflict   |
| S4  | a delivered delivery of a subscription that is off                | 409 `webhook.subscription_disabled`; no table changed; nothing queued                    | conflict   |
| S5  | a delivery id under another subscription's path                   | 404 `webhook.delivery_not_found`; a subscription nobody has, 404                         | notfound   |
| S6  | an id longer than 64 characters                                   | 400                                                                                      | validation |
| S7  | no cookie; a customer; an operator without the capability         | 401; 403; 403; no table changed                                                          | unauth     |
| S8  | the capability and a stale step-up                                | 403 `STEP_UP_REQUIRED`; no table changed                                                 | forbidden  |
| S9  | 🔒 a tenant's operator holding the capability in its organisation | 403 `webhook.subscriptions_are_the_instances`; with `:all_orgs`, served                  | ownership  |
