---
id: POST /admin/export-presets/
auth: admin
feature: "—"
test: test/endpoint/admin/export-presets.test.ts
dependsOn:
  - GET /admin/exports/
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "Saving is not taking — a personal column may be saved by anybody, and the capability is asked at every citation instead."
---

# POST /admin/export-presets/ — scenarios

- **Auth:** admin · **Permission:** the exporter's own base permission; **not** the personal-column
  one
- **Test:** `test/endpoint/admin/export-presets.test.ts`

## 🔴 The case this feature exists to get right is not on this surface

A preset is a shorthand and never a permission (D57.7). Saving one naming a person's column is
allowed for anybody, and the capability is asked **at every citation** — because the answer changes
as an operator's grants change, and a preset that carried its creator's capability would be a stored
bypass: made once by somebody who held `users.personal.export`, cited forever by somebody who does
not.

That is asserted where it can actually fail, on the export request path, in `export-presets.test.ts`
→ **"refuses a personal column cited through a preset EXACTLY as it refuses one named by hand
(AC2)"** and **"still requires a reason from an operator who DOES hold the capability (AC3)"** —
each written as a comparison between two responses rather than as two expectations that happen to
agree. It is **not** repeated here. Two tests of one rule disagree the day the rule changes, and the
one beside the citation path is the one that should win. The credit names the tests rather than the
file: a file reference cannot be falsified later, and a title can be grepped for the day somebody
weakens or deletes it.

What this document owes is the other half: the bounds, the names and the refusals of the save itself.

## What is checked here, and why an unknown column sometimes is not

A column key must belong to this exporter — **except** on an exporter declaring `dynamicColumns`,
whose columns only exist once the filters are known (a form's fields, a customer's profile
questions). No amount of checking at save time can tell a valid one of those from a typo, so the
refusal applies where it is knowable and the rest are checked at citation by the one implementation
of "is this a column of this exporter".

`catalog.prices` is the vehicle for every creation-time scenario here, and the reason is a property
of the definition rather than a preference: it declares no `dynamicColumns`. Asserting the refusal on
an exporter that has them would be asserting the opposite rule.

## 🔴 Two name checks that both answer 400 and are not the same check

`minLength: 1` on the schema is satisfied by a single space. The service trims and refuses
separately. A test that only sent `""` would exercise the schema and report the service's check as
covered — so S5 sends whitespace, and asserts that nothing was stored under an empty name.

The same doubling is on the column bound: `maxItems: 200` on the schema and `PRESET_COLUMNS_MAX` in
the service agree on the number, and the schema fires first. The service's is not dead — it guards a
caller reaching `savePreset` without the route — and S6 records which of the two the request path
actually meets.

## The conflict is the index, not a prior read

The constraint is `(ownerId, exporterKey, name)` and the service catches `P2002` rather than reading
first: two tabs saving "Weekly" at once both pass a prior read, and only the index decides. S8
asserts all three sides of that key — the same name twice for one exporter is a 409, the same name
under a different exporter is a 201, and another owner's identical name is a 201.

## Scenarios

| #   | Given / When                                                                                                             | Then                                                                                                                                    | Class      |
| --- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | One column, then every column, saved for the same exporter                                                               | 201 for both; each read back through `GET /{id}` and from the row itself                                                                | round-trip |
| S2  | 🔴 A name carrying RTL text and a combining mark                                                                         | 201, and the row holds the name byte for byte — asserted in the database, because a normalising write would still echo what it was sent | happy      |
| S3  | No `exporterKey`; no `name`; no `columnKeys`; a field the body does not declare; an empty name; a name of 121 characters | 400 `REQUEST_VALIDATION` naming the field                                                                                               | validation |
| S4  | An empty column list; a duplicate key; a column this exporter does not have                                              | 400 for each, the unknown column NAMED, and nothing stored                                                                              | validation |
| S5  | 🔴 A name of three spaces                                                                                                | 400, and no row stored under an empty name — the schema's `minLength` cannot see this                                                   | validation |
| S6  | 201 column keys                                                                                                          | 400, and nothing stored                                                                                                                 | validation |
| S7  | 🔴 An exporter this operator may not run, and one that does not exist                                                    | 404 for both, byte-identical, and nothing stored                                                                                        | notfound   |
| S8  | 🔴 "Weekly" saved twice for one exporter; then under another exporter; then by another owner                             | 409; 201; 201                                                                                                                           | conflict   |
| S9  | No session; a signed-in customer                                                                                         | 401; 403                                                                                                                                | unauth     |

**Not applicable.** `forbidden` — there is no 403 on this surface. An exporter the caller may not run
is S7's 404, on purpose, and the personal-column capability is deliberately **not** asked here at
all. `ownership` — a create has no prior owner; the read and write routes carry that class.
`feature-gate` — not behind a flag. `locale` — the name is the operator's own text. `list` — a
create. `pii` — the response is the row just written and carries no owner (asserted on the list
document, which reads the same renderer). `ratelimit` — not metered; one small private row.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
