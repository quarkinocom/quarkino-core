---
id: GET /admin/currencies/
auth: admin
feature: "—"
test: test/endpoint/admin/currencies-and-sale-rules.test.ts
dependsOn: []
settings: []
i18n: currency names are localized for the reader
notes: "Four permissions on this router — list, view, create, edit — all inside `settings:manage` with MANAGE, so no actor can tell them apart (#956)."
---

# GET /admin/currencies/ — scenarios

- **Auth:** admin · **Permission:** `currencies.list`
- **Test:** `test/endpoint/admin/currencies-and-sale-rules.test.ts`

## Four permissions, one grant

The router declares `currencies.list`, `currencies.view`, `currencies.create` and `currencies.edit`.
All four are actions on `currencies`, which `settings:manage` carries with MANAGE — so every holder
has all four and no actor-driven test can separate them. Re-guarding any of these routes with any
other of the four is invisible to this file, and any claim that the scenarios "prove the right
permission is attached" would be false. They prove the refusal that exists: an actor without
`settings:manage` is denied.

Recorded rather than worked around, because the previous bundle in this lane shipped a guard sweep
whose preamble claimed more than the sweep established, and the correction is the reason the claim
is stated this way here.

## Scenarios

| #   | Class  | Scenario                        | Expect                                         |
| --- | ------ | ------------------------------- | ---------------------------------------------- |
| 1   | 200    | list                            | the registered currencies with pagination meta |
| 2   | 403 🔴 | an admin holding `users:manage` | 403                                            |
| 3   | 401    | no cookie                       | 401                                            |
