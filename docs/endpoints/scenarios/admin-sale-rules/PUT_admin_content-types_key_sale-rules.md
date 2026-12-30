---
id: PUT /admin/content-types/{key}/sale-rules
auth: admin
feature: "—"
test: test/endpoint/admin/currencies-and-sale-rules.test.ts
dependsOn:
  - GET /admin/content-types/{key}/sale-rules
settings: []
i18n: error messages only
notes: "Writes only the submitted keys and leaves the rest of the type's config alone. Refuses a write built on a stale read."
perf:
  notBenchable: "single update plus a cache bust"
---

# PUT /admin/content-types/{key}/sale-rules — scenarios

- **Auth:** admin · **Permission:** per panel, inside
- **Depends on:** `GET /admin/content-types/{key}/sale-rules`
- **Test:** `test/endpoint/admin/currencies-and-sale-rules.test.ts`

## 🔴 AC2 is already met, by tests that already exist

> A panel field is validated against its typed descriptor — a percent above its maximum, an unknown
> enum value — with the field named, and an unknown panel key is rejected.

`test/integration/admin-sale-rules.test.ts` has "rejects a value outside its range and persists
nothing", "rejects an unknown rule key outright", "refuses a rule whose dependency is unmet", and
"answers 403 — not a field message — when the writer lacks the panel's capability". It also has
"changes only the submitted keys and leaves other config blocks alone", "refuses a write built on a
stale read", "writes exactly one audit row carrying only the changed keys", and "takes effect
immediately for the rest of the system (cache busted)".

Referenced, not rewritten. The criterion is ticked against those named tests.

This document covers the round-trip and the status classes the endpoint owes on top of them.

## Scenarios

| #   | Class       | Scenario                                                                                                                | Expect                                                                                                                                                      |
| --- | ----------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 200         | save a value                                                                                                            | 200, and the form reads it back                                                                                                                             |
| 2   | 404         | a content type that does not exist                                                                                      | 404                                                                                                                                                         |
| 3   | 401         | no cookie                                                                                                               | 401                                                                                                                                                         |
| 4   | `forbidden` | An operator of another organisation (a tenant) who holds the permission, writing the sale rules                         | 403 `FORBIDDEN`, key `sale_rules.rules_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds |
| 5   | 422         | 🔴 the tax class it names is deleted while the rules are saved (in `test/endpoint/admin/tax-class-delete-race.test.ts`) | 422 on `tax_class`; the type names no class that is gone                                                                                                    |

## Switching the shop on or off is recorded (#7: F-043)

`enabled` is in the change list the audit row and the opt-in alert are built from, as
`{ key: "enabled", panel: "enabled", from, to }`, first in the list. Saving the same answer again
records no change.

| Scenario               | Expected                                                    | Test                                         |
| ---------------------- | ----------------------------------------------------------- | -------------------------------------------- |
| on, on again, then off | three audit rows: `false → true`, no change, `true → false` | `currencies-and-sale-rules.test.ts` 🔴 F-043 |
