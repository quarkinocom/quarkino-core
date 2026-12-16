# Export presets

A preset is a person's own named choice of columns for one exporter: "Accountant's columns", "Labels for the courier". It holds no filters and no format, belongs to one operator, and is cited when the export is asked for.

## Who, and what must be true first

- A signed-in operator. No permission of its own; the exporter must be one they may run when they save or edit.
- A preset is private. There is no sharing and no administrator's view.

## The map

```mermaid
flowchart LR
  E["An exporter I may run"] --> S["Save columns under a name"]
  S --> L["My presets"]
  L -->|"cite in an export"| X["POST /admin/exports/ with presetId"]
  L --> ED["Rename or change columns"]
  L --> DEL["Delete"]
  X -->|"columns checked against today's rights"| J["Job"]
```

## Journeys

### J1. Keep a choice of columns and use it every month

**Where they are.** Exports, with an exporter open and columns ticked.

1. `POST /admin/export-presets/` with `exporterKey`, `name` (1 to 120), `columns` (1 to 200, in order) → `201` with the preset.
2. Next month: `GET /admin/export-presets/?exporterKey=…` → theirs for that exporter.
3. `GET /admin/export-presets/{id}` → one, to show what it holds.
4. `POST /admin/exports/` with `presetId` and no `columns` ([exporting a list](exporting-a-list.md)) → the job.

**Result.** The same columns each time. The file writes them in the exporter's order, whatever order the preset keeps.

**If, and else.**

| What is different                                                | Answer                                                             | What the person sees                                                           | What they can do next           |
| ---------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ------------------------------- |
| No preset yet                                                    | `200`, empty                                                       | "Save this choice"                                                             |                                 |
| Same name again for the same exporter                            | `409 transfer.preset_name_taken`                                   | The name is taken by their own other preset                                    | Another name, or edit that one  |
| Same name for another exporter, or by a colleague                | `201`                                                              | No clash                                                                       |                                 |
| A column twice                                                   | `400 transfer.preset_duplicate_column`                             |                                                                                | Remove one                      |
| More than 200                                                    | `400 transfer.preset_too_many_columns` (or the schema's own `400`) |                                                                                |                                 |
| A column that does not exist                                     | `400 transfer.unknown_column`                                      | Only for exporters whose columns are all fixed                                 |                                 |
| The same, for customers, entries or submissions                  | `201`                                                              | Accepted: late columns cannot be checked here; it fails when used              | Edit the preset                 |
| An exporter they may not run, or unknown, in list filter or save | `404 transfer.unknown_definition`                                  |                                                                                |                                 |
| Personal columns without the personal right                      | `201`                                                              | Saving is allowed; the gate is at use: `403 transfer.personal_columns_refused` | Ask for the right               |
| A colleague's preset id                                          | `404 transfer.preset_not_found`                                    | Like one that never existed                                                    |                                 |
| Cited together with `columns`                                    | `400 transfer.preset_and_columns`                                  |                                                                                | One of the two                  |
| Cited with another exporter                                      | `400 transfer.preset_wrong_exporter`                               |                                                                                |                                 |
| A preset with personal columns, no reason                        | `400 transfer.reason_required`                                     | The reason is per export, never kept in a preset                               | Write it                        |
| Second click on save                                             | `409` on the second                                                | The first was saved                                                            | Reload the list                 |
| Session expired / network lost                                   | `401` / no answer                                                  | The ticks are lost unless the client kept them                                 | Sign in, look at the list first |

**What else changes.** Nothing: no audit, no notice. **Order and time.** Rights are measured at the moment of use, again in the worker. **Can it be taken back.** See J2.

### J2. Rename, change or throw away

1. `PATCH /admin/export-presets/{id}` with `name` and/or `columns` → `200`. It cannot move to another exporter.
2. `DELETE /admin/export-presets/{id}` → `204`.

| What is different                             | Answer                            | What the person sees                                                |
| --------------------------------------------- | --------------------------------- | ------------------------------------------------------------------- |
| They lost the exporter's permission, and edit | `404 transfer.unknown_definition` | The preset still shows in the unfiltered list but cannot be edited  |
| They lost it, and delete                      | `204`                             | Deleting needs no exporter                                          |
| New name is taken                             | `409 transfer.preset_name_taken`  |                                                                     |
| Two tabs edit it                              | `200` both                        | The last one wins; nothing warns                                    |
| Deleted in the other tab                      | `404 transfer.preset_not_found`   |                                                                     |
| A schedule was made from it                   | nothing                           | A schedule keeps its own resolved columns; the preset is not linked |
| A queued job cited it                         | nothing                           | The job already holds its columns                                   |

**Can it be taken back.** Deletion is final. Nothing in the log says it happened.

## Seen as a product

1. A preset has no filters and no format, so "the monthly file" still needs the filter typed each month. Checked.
2. Private only. A team's common choice is remade by each member, while [saved views](../03-governance/saved-views.md) can be shared. An open question.
3. A preset may name a late column that has since been deleted; the person learns it at export time. Checked.

## Operations told here

| Operation                           | Journey | Scenario                                                                                     |
| ----------------------------------- | ------- | -------------------------------------------------------------------------------------------- |
| `GET /admin/export-presets/`        | J1      | [scenario](../../endpoints/scenarios/admin-export-presets/GET_admin_export_presets.md)       |
| `POST /admin/export-presets/`       | J1      | [scenario](../../endpoints/scenarios/admin-export-presets/POST_admin_export_presets.md)      |
| `GET /admin/export-presets/{id}`    | J1      | [scenario](../../endpoints/scenarios/admin-export-presets/GET_admin_export_presets_id.md)    |
| `PATCH /admin/export-presets/{id}`  | J2      | [scenario](../../endpoints/scenarios/admin-export-presets/PATCH_admin_export_presets_id.md)  |
| `DELETE /admin/export-presets/{id}` | J2      | [scenario](../../endpoints/scenarios/admin-export-presets/DELETE_admin_export_presets_id.md) |
