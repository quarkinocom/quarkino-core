# Export schedules

"Send yesterday's orders to the warehouse's bucket every night at two." A schedule is a standing export: one person's authority, one exporter, fixed columns and filters, one [destination](export-destinations.md), a daily, weekly or monthly moment. Nobody is present when it runs, so its rules are stricter than those of a hand-made export.

## Who, and what must be true first

- The switch `scheduled_exports` (off by default, [features](../04-instance/features.md)) to create or enable. Reading, disabling and deleting work without it.
- The right to run the exporter; to create, also `export_destinations.view`.
- A destination in the same organization.
- The schedule runs with the **creator's** rights, asked again at every firing.

## The map

```mermaid
stateDiagram-v2
  [*] --> Enabled: create
  Enabled --> Disabled: an operator switches it off
  Enabled --> Disabled: creator lost the export or personal right
  Disabled --> Enabled: switched on, next run recalculated
  Enabled --> [*]: delete
  Disabled --> [*]: delete
  Enabled --> Enabled: run DELIVERED, SKIPPED or FAILED
```

## Journeys

### J1. Promise a file every night

**Where they are.** Exports, "Schedules", a form.

1. `GET /admin/export-destinations/` to choose a destination, `GET /admin/exports/` to choose an exporter.
2. `POST /admin/export-schedules/` with `name`, `exporterKey`, `cadence` (`DAILY`, `WEEKLY` with `dayOfWeek` 0 to 6, `MONTHLY` with `dayOfMonth` 1 to 28), `destinationId`, and perhaps `filters`, `columns` or `presetId`, `format` (`csv`, `xlsx`, `json`), `sendAtMinute` (default 120, two in the morning), `reason` → `201` with `nextRunAt`.
3. `GET /admin/export-schedules/` and `GET /admin/export-schedules/{id}` → what was promised.

**Result.** The columns are resolved **now** and kept as keys. A column added to the exporter next year is not in the file; a preset edited next week changes nothing.

**If, and else.**

| What is different                               | Answer                                                | What the person sees                                                             | What they can do next                  |
| ----------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------- |
| The switch is off                               | `400 transfer.schedule.feature_off`                   | Where to enable it                                                               | [Features](../04-instance/features.md) |
| No destination yet                              | an empty list in step 1                               | They cannot finish                                                               | [Make one](export-destinations.md)     |
| Destination of another organization             | `404 transfer.destination.not_found`                  |                                                                                  |                                        |
| No right to see destinations                    | `403`                                                 | Being allowed to export is not being allowed to choose where files go            | Ask a colleague who holds both         |
| Unknown or forbidden exporter                   | `404 transfer.unknown_definition`                     | One answer for both; without a list scope `403 transfer.export_forbidden`        | Choose another                         |
| A bad filter, column or preset                  | as in [exporting a list](exporting-a-list.md)         |                                                                                  |                                        |
| Personal columns, no reason                     | `400 transfer.reason_required`                        | Asked now, because nobody can be asked at night                                  | Write it                               |
| No personal columns, **with** a reason          | `201`                                                 | Looks right; every firing fails (Seen as a product, 1)                           | Delete, make it again without a reason |
| `WEEKLY` without a day, `MONTHLY` without a day | `500`                                                 | "Something went wrong" (Seen as a product, 2)                                    | Choose a day                           |
| Day 29, 30 or 31                                | `400 REQUEST_VALIDATION`                              | No "last day of the month"                                                       | 28                                     |
| `jsonl`                                         | `400 REQUEST_VALIDATION`                              | A hand-made export offers it, a schedule does not                                |                                        |
| The same promise already exists (any name)      | `409 transfer.schedule.duplicate`, naming its id      |                                                                                  | Open that one                          |
| Second click                                    | `409` on the second                                   | The first is there                                                               |                                        |
| Instance in another time zone or calendar       | the instance's `reports_timezone` and report calendar | "Two in the morning" is the shop's; "day 1" is the first of the shop's own month | [Settings](../04-instance/settings.md) |
| Session expired                                 | `401`                                                 | Form lost                                                                        |                                        |

**What else changes.** An audit entry. **Order and time.** The first run is the next matching moment after now. **Can it be taken back.** J3.

### J2. It runs, and someone looks at how it went

**Where they are.** Nobody, then somebody in the morning.

1. A sweep every five minutes finds what is due, at most 25 schedules a time, and claims each `(schedule, due moment)` once, whatever the number of workers. `nextRunAt` moves forward from the due moment.
2. The run asks for an export as the creator, builds it, and puts it in the bucket as `<prefix>/<day>-<name>-<run id>.<format>`.
3. `GET /admin/export-schedules/{id}/runs` → the last 50: `DELIVERED` with bytes and the key, `SKIPPED` or `FAILED` with a sentence.

**Result.** A file in the bucket. A copy also sits in the instance's own storage for the usual days, and the job appears in the creator's own job list and counts in their quota.

**If, and else.**

| What is different                                      | What happens                                                    | Who is told                                                                                |
| ------------------------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| No run yet                                             | empty history                                                   |                                                                                            |
| The creator lost the export right, or the personal one | run `SKIPPED`, schedule **disabled** with the reason            | `export_schedule.disabled` by email to the administrators. Never narrowed to fewer columns |
| The creator lost only the **list** right               | run `FAILED` every time, schedule stays on                      | from the third failure in a row                                                            |
| The creator's account was deleted                      | the schedules go with it (foreign key)                          | nobody                                                                                     |
| The feature was switched off                           | the sweep does nothing; a claimed run is `SKIPPED`              | nobody; when it comes back, each missed moment fires, one per schedule per sweep           |
| The module of the exporter is off                      | `SKIPPED` with the reason, stays enabled                        | nobody                                                                                     |
| The bucket refuses or the network fails                | `FAILED`, stays enabled, no retry until the next moment         | after three in a row, at **every** further failure, `export_schedule.failing`              |
| The worker was down for a week                         | a daily schedule then fires seven times, one every five minutes | each file is named by its due day, but all seven hold **today's** rows                     |
| Two workers race for the new job                       | the run may say "the export produced no file"                   | Seen as a product, 3                                                                       |
| Nothing matches the filters                            | `DELIVERED`, a file with a header                               |                                                                                            |
| A column was removed from the exporter                 | `FAILED` (`transfer.unknown_column`)                            | from the third                                                                             |
| A filter of "this month" was wanted                    | impossible: filters are fixed values                            | the same two dates every night                                                             |

**What else changes.** Transfer audit entries in the creator's name; the personal disclosure entry with the stored reason. **Can it be taken back.** A delivered file is in somebody else's bucket.

### J3. Pause, resume, end it

1. `PATCH /admin/export-schedules/{id}` `{ isEnabled: false }` → `200`; the reason reads "switched off by an operator".
2. `PATCH` `{ isEnabled: true }` → `200`; the next moment is counted from now, so paused nights are not made up.
3. `DELETE /admin/export-schedules/{id}` → `204`, history included.

| What is different                                  | Answer                              | What happens                                                                                              |
| -------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Enabling with the switch off                       | `400 transfer.schedule.feature_off` |                                                                                                           |
| Enabling one that was disabled for a lost right    | `200`                               | Not re-checked; the next firing disables it again                                                         |
| Any other field                                    | `400 REQUEST_VALIDATION`            | Nothing else is editable: delete and make it again                                                        |
| Not the creator                                    | `200`                               | Anyone in the organization who may run that exporter may pause or delete it; it still runs as the creator |
| May not run that exporter, or another organization | `404 transfer.schedule.not_found`   |                                                                                                           |
| A cross-organization operator                      | listed, then `404` when opened      | Seen as a product, 5                                                                                      |
| The exporter's module is off                       | `404 transfer.unknown_definition`   | It cannot be read, paused or deleted: **dead end** until the module is back                               |
| Paused between the claim and the delivery          | that run is `SKIPPED`               |                                                                                                           |
| Deleted in that moment                             | nothing is delivered                |                                                                                                           |
| Second click on delete                             | `404 transfer.schedule.not_found`   |                                                                                                           |

**Can it be taken back.** Pausing, yes. Deleting, no: the run history goes too; only the audit log keeps the traces.

## Seen as a product

1. **Found:** a non-personal schedule saved with a reason is accepted and then fails at every firing with `transfer.reason_not_required` (src/services/export/schedule.service.ts, `createSchedule` checks only that a needed reason is present; src/services/export/gate.ts, `resolveExportReason` refuses one that is not needed; the stored reason is passed on firing). Checked by reading.
2. **Found:** `WEEKLY` without `dayOfWeek` or `MONTHLY` without `dayOfMonth` is a `500`: the body schema does not ask for it (src/models/export/export.schemas.ts:535) and `nextRunAfter` throws a plain error (src/services/reports/schedule-cadence.ts:114). Checked.
3. **Found:** firing calls `requestExport`, which puts the job on the worker queue, and then runs it itself (src/services/export/schedule.service.ts:520). If the queue's worker claims it first, the firing finds no file and records `FAILED`, while the file is built a moment later and never delivered. Checked by reading; not reproduced.
4. **Found:** a run whose enqueue fails after the claim stays `PENDING` for ever: the claim and the new `nextRunAt` are already written (src/services/export/schedule.service.ts, `scanDueExportSchedules`). Checked.
5. **Found:** the list honours the cross-organization grant, `requireOwnExportSchedule` does not, so a listed schedule opens as `404` (src/services/export/schedule.service.ts). The same function's `requireExporter` makes a schedule of a switched-off module impossible to delete, which then blocks deleting its destination.
6. Filters are literal, so a "yesterday" or "this month" schedule does not exist; the file grows or goes stale. Checked: no relative value in the filter schemas.
7. A creator who loses only the list right makes the schedule fail nightly instead of disabling it. Checked.
8. `export_schedule.failing` repeats every night after the third failure. Checked.
9. The disable reasons and run reasons are English sentences stored in the record, not message keys. Checked.

## Operations told here

| Operation                               | Journey | Scenario                                                                                           |
| --------------------------------------- | ------- | -------------------------------------------------------------------------------------------------- |
| `GET /admin/export-schedules/`          | J1      | [scenario](../../endpoints/scenarios/admin-export-schedules/GET_admin_export-schedules.md)         |
| `POST /admin/export-schedules/`         | J1      | [scenario](../../endpoints/scenarios/admin-export-schedules/POST_admin_export-schedules.md)        |
| `GET /admin/export-schedules/{id}`      | J1      | [scenario](../../endpoints/scenarios/admin-export-schedules/GET_admin_export-schedules_id.md)      |
| `GET /admin/export-schedules/{id}/runs` | J2      | [scenario](../../endpoints/scenarios/admin-export-schedules/GET_admin_export-schedules_id_runs.md) |
| `PATCH /admin/export-schedules/{id}`    | J3      | [scenario](../../endpoints/scenarios/admin-export-schedules/PATCH_admin_export-schedules_id.md)    |
| `DELETE /admin/export-schedules/{id}`   | J3      | [scenario](../../endpoints/scenarios/admin-export-schedules/DELETE_admin_export-schedules_id.md)   |
