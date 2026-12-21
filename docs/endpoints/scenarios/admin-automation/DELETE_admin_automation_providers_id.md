---
id: DELETE /admin/automation/providers/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/automation-providers.test.ts
dependsOn:
  - POST /admin/automation/providers
i18n: n/a
notes: "Remove a model vendor configuration; the usage ledger survives."
---

# DELETE /admin/automation/providers/{id} — scenarios

- **Auth:** admin · **Permission:** `settings.destroy` · **Feature:** none
- **Test:** `test/endpoint/admin/automation-providers.test.ts`

## The ledger outlives the configuration

`model_usage.provider_id` is set null on delete and `provider_key` is a recorded value, so removing a configuration cannot remove the record of what it spent.

## Scenarios

| #   | Given / When                      | Then                                       | Class                 |
| --- | --------------------------------- | ------------------------------------------ | --------------------- |
| 1   | Delete an existing row            | 204, the row is gone                       | `round-trip`          |
| 2   | An unknown id                     | 404                                        | `notfound`            |
| 3   | No cookie / no `settings.destroy` | 401 / 403                                  | `unauth`, `forbidden` |
| 4   | A delete                          | one `automation_provider.delete` audit row | `audit`               |

**Not applicable.** `locale`, `pii`, `ratelimit` — the ordinary admin tier; nothing here reaches a vendor. `validation`, `conflict` — a path id only.
