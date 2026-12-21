---
id: GET /admin/automation/suggestion-quality
auth: admin
feature: "—"
test: test/endpoint/admin/automation-providers.test.ts
dependsOn: []
i18n: n/a
notes: "Per assist action: calls, verdict counts, spend and spend per kept answer."
---

# GET /admin/automation/suggestion-quality — scenarios

- **Auth:** admin · **Permission:** `settings.list` · **Feature:** none
- **Test:** `test/endpoint/admin/automation-providers.test.ts`

## The number the ledger exists to produce

🔴 F-261: `suggestionQualityByAction` computed cost per kept suggestion and nothing read it. Per action key, from the ledger: calls, accepted, edited, discarded, and the unknown ones (answers nobody acted on, counted and never inferred as discards), total spend in minor units, spend per kept answer (accepted plus edited; null with none) and the mean similarity of edited answers.

## Scenarios

| #   | Given / When                                                          | Then                                                                      | Class                 |
| --- | --------------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------- |
| 1   | 🔴 Four answers: accepted, edited, discarded, unacted, 100 minor each | one action with `costMinorTotal` 400, `costMinorPerKept` 200, `unknown` 1 | `round-trip`          |
| 2   | No cookie / no `settings.list`                                        | 401 / 403                                                                 | `unauth`, `forbidden` |

**Not applicable.** `locale`, `pii`, `ratelimit` — the ordinary admin tier; nothing here reaches a vendor. `validation`, `conflict`, `notfound` — no input.
