---
id: DELETE /admin/webhooks/{id}
auth: admin
feature: webhooks
permission: webhooks.destroy
test: test/endpoint/admin/webhooks.test.ts
dependsOn:
  - POST /admin/webhooks/
settings: []
i18n: n/a
notes: "204; the subscription and its log go together, and a delivery still to be tried is not sent. A second delete is 404. Fresh step-up; the instance's only."
---

# DELETE /admin/webhooks/{id} — scenarios

- **Auth:** admin, `webhooks.destroy` (the capability `webhooks:manage`), **plus an unconditional
  fresh step-up**, acting for the instance
- **Feature:** `webhooks`
- **Test:** `test/endpoint/admin/webhooks.test.ts`

Deletes a subscription and the log of what was sent to it (#1246 T5). One statement deletes and
answers, so two deletes at once make one, and the second is told 404 as one that was simply second.
A send already on the queue finds no row and sends nothing.

| #   | Given / When                                               | Then                                                                                    | Class     |
| --- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------- | --------- |
| S1  | a subscription with a delivery                             | 204; neither row is left; one audit entry naming its host                               | happy     |
| S2  | the same request again; a read of it                       | 404 `webhook.not_found` both                                                            | notfound  |
| S3  | the capability and a stale step-up; 🔒 a tenant's operator | 403 `STEP_UP_REQUIRED`; 403 `webhook.subscriptions_are_the_instances`; no table changed | forbidden |
| S4  | no cookie; a customer; an operator without the capability  | 401; 403; 403                                                                           | unauth    |
