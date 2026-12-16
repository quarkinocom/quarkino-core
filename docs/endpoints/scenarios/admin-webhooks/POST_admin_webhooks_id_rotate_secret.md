---
id: POST /admin/webhooks/{id}/rotate-secret
auth: admin
feature: webhooks
permission: webhooks.edit
test: test/endpoint/admin/webhooks.test.ts
dependsOn:
  - POST /admin/webhooks/
settings: []
i18n: n/a
notes: "A new signing secret, answered once with no-store; the one before keeps signing for 24 hours unless `expirePrevious`. 409 when another rotation replaced the secret it read. Fresh step-up; the instance's only."
---

# POST /admin/webhooks/{id}/rotate-secret — scenarios

- **Auth:** admin, `webhooks.edit` (the capability `webhooks:manage`), **plus an unconditional
  fresh step-up**, acting for the instance
- **Feature:** `webhooks`
- **Test:** `test/endpoint/admin/webhooks.test.ts`

Rotates a subscription's secret (#1246 T6, W8). The answer is the second and last place a secret
appears, beside the one that made the subscription, sent with `Cache-Control: no-store`. Until
`previousSecretExpiresAt` (24 hours on) each request carries two signatures, one by each secret, so
the receiver is changed without a request it cannot verify. `expirePrevious: true` stops the old one
at once, for a secret that leaked. A previous secret still in its overlap is replaced: two sign at
most.

The write is conditional on the secret as it was read, so of two rotations at once the second is
told 409 rather than answered a secret the first had already replaced.

| #   | Given / When                                                      | Then                                                                                       | Class      |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------- |
| S1  | a subscription; `{}`                                              | 200, `no-store`; a new `whsec_` secret; `previousSecretExpiresAt` a day on                 | happy      |
| S2  | S1's row                                                          | signs with the new secret and the old one; past the overlap, with the new one only         | round-trip |
| S3  | S1                                                                | the subscription read back holds no `whsec_`; the audit entry names the host and no secret | pii        |
| S4  | `{ "expirePrevious": true }`                                      | 200; `previousSecretExpiresAt` null; one secret signs                                      | happy      |
| S5  | another rotation lands between this one's read and its write      | 409 `webhook.secret_rotated_meanwhile`; the other's secret stands; no audit entry          | conflict   |
| S6  | no body                                                           | 400: the body is an object, `{}` for the defaults                                          | validation |
| S7  | an id nobody has                                                  | 404 `webhook.not_found`                                                                    | notfound   |
| S8  | no cookie; a customer; an operator without the capability         | 401; 403; 403; no table changed                                                            | unauth     |
| S9  | the capability and a stale step-up                                | 403 `STEP_UP_REQUIRED`; no table changed                                                   | forbidden  |
| S10 | 🔒 a tenant's operator holding the capability in its organisation | 403 `webhook.subscriptions_are_the_instances`; with `:all_orgs`, served                    | ownership  |
