---
id: GET /admin/automation/providers
auth: admin
feature: "—"
test: test/endpoint/admin/automation-providers.test.ts
dependsOn: []
i18n: n/a
notes: "The configured model vendors; credentials are field names only."
---

# GET /admin/automation/providers — scenarios

- **Auth:** admin · **Permission:** `settings.list` · **Feature:** none
- **Test:** `test/endpoint/admin/automation-providers.test.ts`

## What the list shows

Until F-226 no operation configured a model vendor, so every assist action and translation answered `automation.not_configured` and the only way in was the database. The list shows each row with `credentialFields` (which are set) and `requiredCredentialFields` (what its adapter needs), never a value. `?purpose=` narrows to translation, assist or vision.

Beside the rows, `adapters` answers what a new row may name: per purpose, each registered adapter with its label, whether it is `metered`, its `credentialFields` and its `settingFields` (null where it declares none). A module's adapter is in it. `usageCurrency` is the currency of `pricePerMillionMinor`.

## Scenarios

| #   | Given / When                                               | Then                                                                                                             | Class                 |
| --- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------- |
| 1   | A configured provider, then `?purpose=` of another purpose | 200 with the row, then an empty list                                                                             | `list`                |
| 2   | A credential was written                                   | the response names the field and never carries the value                                                         | `round-trip`          |
| 3   | `adapters`, in English and in Persian, then of one purpose | the three shipped ones per purpose with their fields; the labels follow the language; only the purpose asked for | `list`, `locale`      |
| 4   | A purpose outside the three                                | 400                                                                                                              | `validation`          |
| 5   | No cookie / no `settings.list`                             | 401 / 403                                                                                                        | `unauth`, `forbidden` |

**Not applicable.** `pii`, `ratelimit` — the ordinary admin tier; nothing here reaches a vendor. `conflict`, `notfound` — a list.
