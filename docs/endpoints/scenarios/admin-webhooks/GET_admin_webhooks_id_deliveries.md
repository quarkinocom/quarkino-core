---
id: GET /admin/webhooks/{id}/deliveries
auth: admin
feature: webhooks
permission: webhooks.view
test: test/endpoint/admin/webhooks.test.ts
dependsOn:
  - POST /admin/webhooks/
settings: []
i18n: n/a
notes: "One subscription's deliveries, newest first, paginated, by status and by event. What each attempt was answered, never the payload. Kept 30 days. The instance's only."
---

# GET /admin/webhooks/{id}/deliveries — scenarios

- **Auth:** admin, `webhooks.view` (the capability `webhooks:manage`), acting for the instance
- **Feature:** `webhooks`, off by default: 404 while it is off
- **Test:** `test/endpoint/admin/webhooks.test.ts`

The log of what was sent to one subscription (#1246 T6, W9): each delivery's event and its id (the
`webhook-id` a receiver dedupes on), its status, the attempts of its current round, how often an
operator re-sent it, when it is tried next, and what the last attempt was answered, as a status code
and the first line of an error. Rows are kept 30 days from when each was made (the retention entry
`webhook_deliveries`).

## The lenses

- **Operator.** Newest first; `status=FAILED` finds what to re-send, `eventKey=webhook.test` the
  test events; `sort=occurredAt`, `createdFrom`/`createdTo` as every list.
- **Security.** The payload is not in the answer, and neither is anything the receiver answered but
  its status code: a receiver's body is never read past a drain.
- **Customer.** Dismissed: no customer reaches it.

| #   | Given / When                                                      | Then                                                                         | Class     |
| --- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------- |
| S1  | three deliveries to a subscription, one to another                | 200, the three, newest first, each with its event id, status and last answer | happy     |
| S2  | `status=FAILED`; `eventKey=webhook.test`; `status=LOST`           | the failed one; the test event; 400                                          | happy     |
| S3  | S1's deliveries                                                   | no payload in the answer                                                     | pii       |
| S4  | no cookie; a customer; an operator without the capability         | 401; 403; 403; no table changed                                              | unauth    |
| S5  | the capability and no step-up                                     | 200: a read asks for none                                                    | forbidden |
| S6  | a subscription id nobody has                                      | 404 `webhook.not_found`                                                      | notfound  |
| S7  | 🔒 a tenant's operator holding the capability in its organisation | 403 `webhook.subscriptions_are_the_instances`; with `:all_orgs`, 200         | ownership |
