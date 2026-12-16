---
id: GET /admin/webhooks/{id}
auth: admin
feature: webhooks
permission: webhooks.view
test: test/endpoint/admin/webhooks.test.ts
dependsOn:
  - POST /admin/webhooks/
settings: []
i18n: n/a
notes: "One subscription as it stands, without its secret. 404 `webhook.not_found`; 403 for a tenant's operator, before the row is read."
---

# GET /admin/webhooks/{id} — scenarios

- **Auth:** admin, `webhooks.view` (the capability `webhooks:manage`), acting for the instance
- **Feature:** `webhooks`
- **Test:** `test/endpoint/admin/webhooks.test.ts`

One subscription (#1246 T5): its URL, events, whether it is on, why the system switched it off, its
last 2xx, since when it fails, and while a rotation's overlap lasts, when the old secret stops
signing. Never the secret.

| #   | Given / When                                                    | Then                                                                               | Class        |
| --- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------ |
| S1  | a subscription                                                  | 200, with no secret in the body                                                    | happy        |
| S2  | an id nobody has; a deleted subscription's                      | 404 `webhook.not_found`                                                            | notfound     |
| S3  | 🔒 a tenant's operator, an id that exists and one that does not | 403 `webhook.subscriptions_are_the_instances` both: the answer is about the caller | ownership    |
| S4  | no cookie; a customer; an operator without the capability       | 401; 403; 403                                                                      | forbidden    |
| S5  | the feature off                                                 | 404                                                                                | feature-gate |
