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

🔴 F-261: `suggestionQualityByAction` computed cost per kept suggestion and nothing read it. Per action key, from the ledger: calls, accepted, edited, discarded, and the unknown ones (answers nobody acted on, counted and never inferred as discards), the spend and the spend per kept answer (accepted plus edited; null with none) and the mean similarity of edited answers.

🔴 #366: the spend was one sum over every currency of the ledger, and named none. `costs` has one entry per currency, unconverted. `costMinorTotal` and `costMinorPerKept` are in `currencyCode` (the usage currency), converted at the latest rates; a currency with no rate is named in `leftOutCurrencies` and is in neither figure, nor are its kept answers.

## Scenarios

| #   | Given / When                                                          | Then                                                                                               | Class                 |
| --- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------- |
| 1   | 🔴 Four answers: accepted, edited, discarded, unacted, 100 minor each | one action with `costMinorTotal` 400, `costMinorPerKept` 200, `unknown` 1                          | `round-trip`          |
| 2   | 🔴 #366: rows in EUR and USD, first with no rate, then with one       | two entries in `costs` both times; the figure is the euros' alone and says so, then both converted | `round-trip`          |
| 3   | No cookie / no `settings.list`                                        | 401 / 403                                                                                          | `unauth`, `forbidden` |

**Not applicable.** `locale`, `pii`, `ratelimit` — the ordinary admin tier; nothing here reaches a vendor. `validation`, `conflict`, `notfound` — no input.
