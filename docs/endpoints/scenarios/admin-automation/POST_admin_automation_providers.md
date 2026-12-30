---
id: POST /admin/automation/providers
auth: admin
feature: "—"
test: test/endpoint/admin/automation-providers.test.ts
dependsOn: []
i18n: n/a
notes: "Configure a model vendor; credentials are encrypted on write."
---

# POST /admin/automation/providers — scenarios

- **Auth:** admin · **Permission:** `settings.create` · **Feature:** none
- **Test:** `test/endpoint/admin/automation-providers.test.ts`

## A provider made through the API makes assist work

🔴 F-226: `createProviderForAdmin` existed and nothing called it. This route is the way in. The adapter must be registered for the purpose (422 `automation.provider_unknown` / `provider_wrong_purpose`), a row may be enabled only with every credential its adapter declares (422 `automation.provider_credentials_missing`), the same holds for its required settings (422 `automation.provider_settings_missing`), a declared setting of the wrong type, range or shape is refused enabled or not (422), a secret-shaped key in `settings` is refused (422), and a duplicate `key` is 409. The write is audited by key, never by credential.

## Scenarios

| #   | Given / When                                                                                      | Then                                                     | Class                 |
| --- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | --------------------- |
| 1   | 🔴 Create an enabled row with credentials, then run an assist action                              | 201, the action answers 200                              | `round-trip`          |
| 2   | Enabled with no credentials; an unknown adapter; a secret-shaped settings key                     | 422 each                                                 | `validation`          |
| 3   | 🔴 `openai_compatible` enabled with no address or model; an address that is none; a price in text | 422 each, by field (`settings.baseUrl`); nothing written | `validation`          |
| 4   | An unknown body property                                                                          | 400                                                      | `validation`          |
| 5   | The same `key` twice                                                                              | 409                                                      | `conflict`            |
| 6   | No cookie / no `settings.create`                                                                  | 401 / 403                                                | `unauth`, `forbidden` |
| 7   | A create                                                                                          | one `automation_provider.create` audit row               | `audit`               |

**Not applicable.** `locale`, `pii`, `ratelimit` — the ordinary admin tier; nothing here reaches a vendor. `notfound` — no id.
