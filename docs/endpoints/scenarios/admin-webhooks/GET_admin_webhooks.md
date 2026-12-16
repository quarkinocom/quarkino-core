---
id: GET /admin/webhooks/
auth: admin
feature: webhooks
permission: webhooks.list
test: test/endpoint/admin/webhooks.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The instance's subscriptions, newest first, paginated. No secret in it. 403 `webhook.subscriptions_are_the_instances` for an operator acting in an organisation without the permission `:all_orgs`."
---

# GET /admin/webhooks — scenarios

- **Auth:** admin, `webhooks.list` (the capability `webhooks:manage`), acting for the instance
- **Feature:** `webhooks`, off by default: 404 while it is off
- **Test:** `test/endpoint/admin/webhooks.test.ts`

The URLs subscribed to domain events (#1246, `docs/milestones/1246-outbound-webhooks.md`), each
with whether it is on, why the system switched it off (`gone`, `failing`), its last 2xx and since
when it fails.

## Whose list it is

A subscription receives every organisation's events, and four of the events name no organisation at
all. So the list is the instance's: an operator acting in the root organisation, or holding the
permission `:all_orgs`, reads it; one acting in another organisation is 403
`webhook.subscriptions_are_the_instances`, asked before any row is read (W10).

## The lenses

- **Operator.** Newest first; `sort=url`, `createdFrom`/`createdTo` as every list.
- **Security.** No secret is in the answer, and no property one could be put in: the secret is in
  the one answer that made the subscription.
- **Customer.** Dismissed: no customer reaches it.

| #   | Given / When                                                      | Then                                                                 | Class        |
| --- | ----------------------------------------------------------------- | -------------------------------------------------------------------- | ------------ |
| S1  | two subscriptions, `pageSize=1`                                   | 200, the newer; `total: 2`                                           | list         |
| S2  | a subscription made with a secret                                 | the answer carries no `whsec_` and no part of the secret             | pii          |
| S3  | no cookie; a customer; an operator without the capability         | 401; 403; 403; no table changed                                      | forbidden    |
| S4  | 🔒 a tenant's operator holding the capability in its organisation | 403 `webhook.subscriptions_are_the_instances`; with `:all_orgs`, 200 | ownership    |
| S5  | the feature off                                                   | 404                                                                  | feature-gate |

**Not applicable.** `validation`: the list contract's own query, tested where it is defined.
`locale`: no translatable content.
