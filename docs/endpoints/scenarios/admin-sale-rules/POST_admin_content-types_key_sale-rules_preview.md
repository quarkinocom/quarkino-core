---
id: POST /admin/content-types/{key}/sale-rules/preview
auth: admin
feature: "—"
test: test/endpoint/admin/currencies-and-sale-rules.test.ts
dependsOn:
  - PUT /admin/content-types/{key}/sale-rules
settings: []
i18n: error messages only
notes: "A dry run. The candidate goes through the SAME validation as a real write, so a preview can never suggest a change the save would reject."
perf:
  notBenchable: "pure computation over a resolved descriptor"
---

# POST /admin/content-types/{key}/sale-rules/preview — scenarios

- **Auth:** admin · **Permission:** per panel, inside
- **Depends on:** `PUT /admin/content-types/{key}/sale-rules`
- **Test:** `test/endpoint/admin/currencies-and-sale-rules.test.ts`

## ⚙️ AC1 holds structurally, and saying so is worth more than a sabotage

> The dry-run preview does not persist anything: after a preview the stored rules are byte-identical.

It does not persist anything, and the reason is not a guard: `previewSaleRulesForAdmin` resolves the
current rules, validates the candidate, builds a before/after and returns it. **There is no write
call in the function.** Making one fail would mean _adding_ a write, which tests the author's
imagination rather than the code.

So the scenario is a **regression guard, not a proof** — worth having, because the day someone adds
a save to this path it speaks, and the day the preview starts caching its resolution it speaks too.
It is marked ⚙️ rather than 🔴 for that reason.

What the scenario does add over the existing "writes nothing at all" next door is the criterion's own
wording: it serialises the type's whole `config` before and after and compares the strings. That
catches a write that set a key back to the same value and left a different serialisation behind,
which a field-by-field check would miss.

## Scenarios

| #   | Class  | Scenario                                        | Expect                                                                            |
| --- | ------ | ----------------------------------------------- | --------------------------------------------------------------------------------- |
| 1   | 200 ⚙️ | **AC1** — preview a change                      | 200, and the stored config is byte-identical                                      |
| 2   | 200    | the candidate is validated as a save would be   | a rejectable candidate is rejected with the same reason (covered next door)       |
| 3   | 404    | a content type that does not exist              | 404                                                                               |
| 4   | 401    | no cookie                                       | 401                                                                               |
| 5   | 200    | 🔴 `enabled` flipped, then sent as it is (#341) | one change `enabled` with its from and to, `before` and `after` say it; then none |
| 6   | 403    | `enabled` without `settings:manage`             | `sale_rules.panel_forbidden`, as the save                                         |
