---
id: GET /admin/export-presets/
auth: admin
feature: "—"
test: test/endpoint/admin/export-presets.test.ts
dependsOn:
  - GET /admin/exports/
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "A preset is a list of which columns another operator finds interesting — so its existence is not a thing this surface will confirm."
---

# GET /admin/export-presets/ — scenarios

- **Auth:** admin · **Permission:** none to list one's own; the exporter's own permission to filter
  by it
- **Test:** `test/endpoint/admin/export-presets.test.ts`

## The owner is the session, and it reaches the query rather than a check after it

There is no owner parameter on any of the five routes. `listPresetsForOwner` puts `ownerId` in the
`where`, so there is no ownership check to forget and somebody else's preset is absent rather than
refused. The repository has no `findById(id)` at all, deliberately.

## 🔴 What is actually being protected

Not a secret. A preset is a name and a list of column keys — but it says which exporters exist, which
of their columns an operator reuses, and therefore what that person's job is. Confirming that such a
row exists is the disclosure, which is why the refusals here are compared rather than counted.

The same reasoning runs one level up. Filtering by an exporter this operator may not run answers
**404**, identical to a key that does not exist: the catalogue answers by omission, and a distinct
refusal here would confirm exactly what the catalogue withheld. S6 compares the two bodies.

## 🔴 The response must not name the owner, and two layers hold it

`ExportPresetRow` carries `ownerId` — the repository selects it, because the service needs it — and
`renderPreset` does not emit it. Measured:

| Sabotage                              | Reddens                      |
| ------------------------------------- | ---------------------------- |
| `renderPreset` returns `ownerId`      | nothing                      |
| `exportPresetSchema` admits `ownerId` | (the renderer produces none) |
| both together                         | S4                           |

`additionalProperties: false` on the response schema is the enforcement; the renderer's shape is the
statement of intent. Neither alone is the guard. This is the second surface in this lane with that
shape — the export status read is the other — and the lesson is the same: a single-layer sabotage
coming back green does not mean the test is blind.

## Unpaginated, on purpose

The ceiling is what one person chose to save for themselves. A list contract over a surface whose
realistic maximum is a dozen rows would be paperwork; the note is here so that a future reader sees a
decision rather than an omission. The querystring is still strict — `additionalProperties: false` —
so an undeclared parameter is a 400 rather than a silently ignored filter.

## Scenarios

| #   | Given / When                                                                           | Then                                                                                             | Class      |
| --- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------- |
| S1  | Two presets saved for two different exporters; the list read unfiltered, then filtered | Both rows unfiltered; one row for the named exporter — two different inputs, not one golden case | happy      |
| S2  | An operator with no presets                                                            | 200 with an empty array, never a 404                                                             | list       |
| S3  | 🔴 Another operator has a preset; this operator lists theirs                           | Empty, while the table demonstrably holds a row                                                  | ownership  |
| S4  | 🔴 Any row, through the list and through the single read                               | Neither body contains the owner's id or names `ownerId`, while the row demonstrably has one      | pii        |
| S5  | An undeclared query parameter; an empty `exporterKey`                                  | 400 `REQUEST_VALIDATION` naming the field                                                        | validation |
| S6  | 🔴 `?exporterKey=` an exporter this operator may not run, and one that does not exist  | 404 for both, byte-identical                                                                     | notfound   |
| S7  | No session; a signed-in customer                                                       | 401; 403                                                                                         | unauth     |

**Not applicable.** `round-trip` — a read; the writes it reports on are the create and the patch.
`conflict` — no write. `forbidden` — there is no capability that grants a narrower view of this
surface: an administrator sees their own presets and nobody else's, and the exporter-level refusal is
S6's 404 rather than a 403, on purpose. `feature-gate` — not behind a flag. `locale` — a preset's
name is the operator's own text and is not translated. `ratelimit` — not metered; it reads one small
private table.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
