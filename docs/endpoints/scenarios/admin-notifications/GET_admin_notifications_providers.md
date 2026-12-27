---
id: GET /admin/notifications/providers/
auth: admin
feature: "—"
permission: notifications.list
test: test/endpoint/admin/notification-providers.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "The providers the registry holds, by channel kind, with the declaration a channel write is validated against. A catalogue the code declares, so never paginated."
---

# GET /admin/notifications/providers/ — scenarios

- **Auth:** admin · **Permission:** `notifications.list` (from `notifications:manage`)
- **Test:** `test/endpoint/admin/notification-providers.test.ts`

A form that creates a channel used to need the client to know every provider and every field. This is
the catalogue (#135): per channel kind, each provider's `type` and its `configFields`, each with
`kind` (`text`, `secret`, `number`, `boolean`, `select`), `required`, `secret`, `min`/`max`,
`options`, `pattern` (its source) and `labelKey`. It reads the registry the sends and the channel
writes use, so a module's provider is listed and nothing here can drift from what is validated.

A range is **enforced**, not only described: `buildStoredConfig` refuses a number outside `min`/`max`
(and a string outside `options`) as `422` naming the field (S5). Declarations only: no stored value,
and no secret, is in the response (S6).

| #   | Given / When                         | Then                                                                                                                             | Class      |
| --- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | an operator                          | 200; every registered provider appears once, under its kind                                                                      | happy      |
| S2  | the same read                        | `EMAIL_SMTP.port` is a required number 1–65535; `password` and `authToken` are `secret`                                          | happy      |
| S3  | every field                          | carries a `labelKey` and `required`/`secret` booleans; `secret` is true exactly when `kind` is `secret`                          | happy      |
| S4  | a channel created, then read         | its own `configFields` are the same descriptions, with the same ranges                                                           | happy      |
| S5  | 🔴 a channel created with port 70000 | 422 `VALIDATION_FAILED` with `details.fields.port`                                                                               | validation |
| S6  | the response bytes                   | no `value` key, and no `default` on a secret                                                                                     | pii        |
| S8  | the same read                        | SMTP's port starts at 587; an SMS price is minor units of `currencyCode`; the FCM key is `multiline`                             | happy      |
| S9  | the same read, in `en` and in `fa`   | every provider has a `labelKey` and a `localizedLabel` in that language; `featureOff` names the feature that stops a kind (#210) | locale     |
| S7  | a guest; a customer                  | 401; 403                                                                                                                         | unauth     |

**Not applicable:** `notfound`, `conflict`, `feature-gate`, `list`
(never paginated: bounded by what the code declares), `round-trip` (a read), `ownership`.
