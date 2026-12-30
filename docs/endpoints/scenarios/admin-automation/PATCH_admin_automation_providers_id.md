---
id: PATCH /admin/automation/providers/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/automation-providers.test.ts
dependsOn:
  - POST /admin/automation/providers
i18n: n/a
notes: "Change a model vendor configuration; an omitted credential keeps its stored value."
---

# PATCH /admin/automation/providers/{id} — scenarios

- **Auth:** admin · **Permission:** `settings.edit` · **Feature:** none
- **Test:** `test/endpoint/admin/automation-providers.test.ts`

## Editing never reads a secret back

An omitted or empty credential keeps what is stored, so a rename does not need the secret again. Enabling re-checks that every required credential is present, judged on the effective adapter and purpose, and so with the required settings. `settings` is replaced whole. The settings are judged only when the request sends `settings`, `providerKey`, `purpose` or `enabled: true`: a rename of an old row is not refused over settings nobody sent.

## Scenarios

| #   | Given / When                                                                                         | Then                                       | Class                 |
| --- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------ | --------------------- |
| 1   | Rename an enabled row without sending credentials                                                    | 200, `credentialFields` unchanged          | `round-trip`          |
| 2   | An unknown id                                                                                        | 404                                        | `notfound`            |
| 3   | A key that another row holds                                                                         | 409                                        | `conflict`            |
| 4   | 🔴 Enable a row with no address; take the model out of an enabled one; rename a row with no settings | 422, 422, 200                              | `validation`          |
| 5   | An empty body                                                                                        | 400                                        | `validation`          |
| 6   | No cookie / no `settings.edit`                                                                       | 401 / 403                                  | `unauth`, `forbidden` |
| 7   | An update                                                                                            | one `automation_provider.update` audit row | `audit`               |

**Not applicable.** `locale`, `pii`, `ratelimit` — the ordinary admin tier; nothing here reaches a vendor.
