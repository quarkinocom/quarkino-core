---
id: PATCH /admin/webhooks/{id}
auth: admin
feature: webhooks
permission: webhooks.edit
test: test/endpoint/admin/webhooks.test.ts
dependsOn:
  - POST /admin/webhooks/
settings: []
i18n: n/a
notes: "Its URL, events, description and whether it is on. Switching it on clears why it was off and since when it failed. Same refusals as creating one. The secret is untouched. Fresh step-up; the instance's only."
---

# PATCH /admin/webhooks/{id} — scenarios

- **Auth:** admin, `webhooks.edit` (the capability `webhooks:manage`), **plus an unconditional
  fresh step-up**, acting for the instance
- **Feature:** `webhooks`
- **Test:** `test/endpoint/admin/webhooks.test.ts`

Changes a subscription (#1246 T5). `enabled: true` switches on one an operator or the system
switched off (`gone`, `failing`), and forgets since when it failed, so its next failure starts the
three days anew (W6). Deliveries that already failed are not sent by it; they are re-sent one by one.

| #   | Given / When                                                                             | Then                                                                                     | Class      |
| --- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------- |
| S1  | a subscription the system switched off as `failing`; `enabled: true`, new events and URL | 200; on; `disabledReason`, `disabledAt`, `failingSince` null; the URL and events as sent | happy      |
| S2  | S1's row                                                                                 | the secret is the one it had; the audit entry names the new host and the changed fields  | round-trip |
| S3  | 🔒 each URL creating one refuses                                                         | 422 with the same key; no table changed                                                  | validation |
| S4  | an empty body                                                                            | 400                                                                                      | validation |
| S5  | an id nobody has                                                                         | 404 `webhook.not_found`                                                                  | notfound   |
| S6  | the capability and a stale step-up; 🔒 a tenant's operator                               | 403 `STEP_UP_REQUIRED`; 403 `webhook.subscriptions_are_the_instances`; no table changed  | forbidden  |
| S7  | no cookie; a customer; an operator without the capability                                | 401; 403; 403                                                                            | unauth     |
