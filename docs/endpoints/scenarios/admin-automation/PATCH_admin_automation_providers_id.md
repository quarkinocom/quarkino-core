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

An omitted or empty credential keeps what is stored, so a rename does not need the secret again. Enabling re-checks that every required credential is present, judged on the effective adapter and purpose.

## Scenarios

| #   | Given / When                                      | Then                                       | Class                 |
| --- | ------------------------------------------------- | ------------------------------------------ | --------------------- |
| 1   | Rename an enabled row without sending credentials | 200, `credentialFields` unchanged          | `round-trip`          |
| 2   | An unknown id                                     | 404                                        | `notfound`            |
| 3   | A key that another row holds                      | 409                                        | `conflict`            |
| 4   | An empty body                                     | 400                                        | `validation`          |
| 5   | No cookie / no `settings.edit`                    | 401 / 403                                  | `unauth`, `forbidden` |
| 6   | An update                                         | one `automation_provider.update` audit row | `audit`               |

**Not applicable.** `locale`, `pii`, `ratelimit` — the ordinary admin tier; nothing here reaches a vendor.
