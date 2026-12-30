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

| What is different                               | Answer                                                                                    | What the person sees                                                                | What they can do next                  |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------- |
| The switch is off                               | `400 transfer.schedule.feature_off`                                                       | Where to enable it                                                                  | [Features](../04-instance/features.md) |
| No destination yet                              | an empty list in step 1                                                                   | They cannot finish                                                                  | [Make one](export-destinations.md)     |
| Destination of another organization             | `404 transfer.destination.not_found`                                                      |                                                                                     |                                        |
| No right to see destinations                    | `403`                                                                                     | Being allowed to export is not being allowed to choose where files go               | Ask a colleague who holds both         |
| Unknown or forbidden exporter                   | `404 transfer.unknown_definition`                                                         | One answer for both; without a list scope `403 transfer.export_forbidden`           | Choose another                         |
| A bad filter, column or preset                  | as in [exporting a list](exporting-a-list.md)                                             |                                                                                     |                                        |
| Personal columns, no reason                     | `400 transfer.reason_required`                                                            | Asked now, because nobody can be asked at night                                     | Write it                               |
| No personal columns, **with** a reason          | `400 transfer.reason_not_required`                                                        | As a hand-made export answers; a blank reason counts as none (Seen as a product, 1) | Leave the reason out                   |
| `WEEKLY` without a day, `MONTHLY` without a day | `400 REQUEST_VALIDATION` naming `dayOfWeek` or `dayOfMonth`                               | The field to fill in (Seen as a product, 2)                                         | Choose a day                           |
| Day 29, 30 or 31                                | `400 REQUEST_VALIDATION`                                                                  | No "last day of the month"                                                          | 28                                     |
| `jsonl`                                         | `400 REQUEST_VALIDATION`                                                                  | A hand-made export offers it, a schedule does not                                   |                                        |
| The same promise already exists (any name)      | `409 transfer.schedule.duplicate`, by its name, with `details.schedule {id, name}` (#358) |                                                                                     | Open that one                          |
| Second click                                    | `409` on the second                                                                       | The first is there                                                                  |                                        |
| Instance in another time zone or calendar       | the instance's `reports_timezone` and report calendar                                     | "Two in the morning" is the shop's; "day 1" is the first of the shop's own month    | [Settings](../04-instance/settings.md) |
| Session expired                                 | `401`                                                                                     | Form lost                                                                           |                                        |

**What else changes.** An audit entry. **Order and time.** The first run is the next matching moment after now. **Can it be taken back.** J3.

### J2. It runs, and someone looks at how it went

**Where they are.** Nobody, then somebody in the morning.

1. A sweep every five minutes finds what is due, at most 25 schedules a time, and claims each `(schedule, due moment)` once, whatever the number of workers. `nextRunAt` moves forward from the due moment.
2. The run asks for an export as the creator and builds it itself (nothing is queued for the transfer worker), and puts it in the bucket as `<prefix>/<day>-<name>-<run id>.<format>`.
3. `GET /admin/export-schedules/{id}/runs` → the last 50: `DELIVERED` with bytes and the key, `SKIPPED` or `FAILED` with `reason` in the reader's language, its `reasonKey` (`transfer.schedule.reason.*`) and `reasonParams` (#349); what a bucket or a database said itself comes as it is, under `…reason.other`.

**Result.** A file in the bucket. A copy also sits in the instance's own storage for the usual days, and the job appears in the creator's own job list and counts in their quota.

**If, and else.**

| What is different                                                                                                                             | What happens                                                                       | Who is told                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No run yet                                                                                                                                    | empty history                                                                      |                                                                                                                                                                                                            |
| The creator lost the export right, the list right or the personal one, in the schedule's organisation, or is no longer an active member there | run `SKIPPED`, schedule **disabled** with the reason; files already delivered stay | `export_schedule.disabled`, to the organisation's ops inbox (the instance's where it has none) and to its people who hold the export right; at the root, to the ops inbox. Never narrowed to fewer columns |
| The creator's account was deleted                                                                                                             | the schedules go with it (foreign key)                                             | nobody                                                                                                                                                                                                     |
| The feature was switched off                                                                                                                  | the sweep does nothing; a claimed run is `SKIPPED`                                 | nobody; when it comes back, each missed moment fires, one per schedule per sweep                                                                                                                           |
| The module of the exporter is off                                                                                                             | `SKIPPED` with the reason, stays enabled                                           | nobody                                                                                                                                                                                                     |
| The bucket refuses or the network fails                                                                                                       | `FAILED`, stays enabled, no retry until the next moment                            | after three in a row, at **every** further failure, `export_schedule.failing`                                                                                                                              |
| A file with personal columns, and it cannot be recorded that it leaves                                                                        | `FAILED`, nothing delivered, stays enabled                                         |                                                                                                                                                                                                            |
| The worker was down for a week                                                                                                                | a daily schedule then fires seven times, one every five minutes                    | each file is named by its due day, but all seven hold **today's** rows                                                                                                                                     |
| The firing's job cannot be queued                                                                                                             | the claim is deleted and `nextRunAt` returns to the owed moment                    | nobody; the next sweep fires it again (Seen as a product, 4)                                                                                                                                               |
| Nothing matches the filters                                                                                                                   | `DELIVERED`, a file with a header                                                  |                                                                                                                                                                                                            |
| A column was removed from the exporter                                                                                                        | `FAILED` (`transfer.unknown_column`)                                               | from the third                                                                                                                                                                                             |
| A filter of "this month" was wanted                                                                                                           | impossible: filters are fixed values                                               | the same two dates every night                                                                                                                                                                             |

**What else changes.** Transfer audit entries in the creator's name; the personal disclosure entry with the stored reason. **Can it be taken back.** A delivered file is in somebody else's bucket.

### J3. Pause, resume, end it

1. `PATCH /admin/export-schedules/{id}` `{ isEnabled: false }` → `200`; `disabledReason` says so in the reader's language, and `disabledReasonKey` is `transfer.schedule.reason.switched_off` (#349).
2. `PATCH` `{ isEnabled: true }` → `200`; the next moment is counted from now, so paused nights are not made up.
3. `PATCH` `{ destinationId }` → `200`: from the next delivery on, the file goes to the other destination (#349). What is sent and when stays. It may go with `isEnabled` in one request.
4. `DELETE /admin/export-schedules/{id}` → `204`, history included.

| What is different                                    | Answer                                                                                                                                      | What happens                                                                                                                                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Enabling with the switch off                         | `400 transfer.schedule.feature_off`                                                                                                         |                                                                                                                                                                                        |
| Enabling one whose creator no longer holds the right | `409 transfer.schedule.creator_lacks_right` (#349)                                                                                          | It stays off: somebody who holds the right makes a new one                                                                                                                             |
| Another destination                                  | what creating the schedule there would be refused with                                                                                      | The switch, the right to the exporter and to its personal columns, a destination in reach (404), and no other schedule sending the same file there (`409 transfer.schedule.duplicate`) |
| Any other field                                      | `400 REQUEST_VALIDATION`                                                                                                                    | Nothing else is editable: delete and make it again                                                                                                                                     |
| Not the creator                                      | `200`                                                                                                                                       | Anyone in the organization who may run that exporter may pause or delete it; it still runs as the creator                                                                              |
| May not run that exporter, or another organization   | `404 transfer.schedule.not_found`                                                                                                           |                                                                                                                                                                                        |
| A cross-organization operator                        | `GET` and `/runs` `200`; `PATCH` and `DELETE` `404 transfer.schedule.not_found`                                                             | The grant `export_destinations.list:all_orgs` is a reading reach: a schedule of another organization opens, and only its own organization pauses or deletes it (Seen as a product, 5)  |
| The exporter's module is off                         | `GET`, `/runs`, pausing and `DELETE` answer its creator, and whoever may delete destinations; enabling is `404 transfer.unknown_definition` | It is not in the list; the refusal to delete its destination names it (#349)                                                                                                           |
| Paused between the claim and the delivery            | that run is `SKIPPED`                                                                                                                       |                                                                                                                                                                                        |
| Deleted in that moment                               | nothing is delivered                                                                                                                        |                                                                                                                                                                                        |
| Second click on delete                               | `404 transfer.schedule.not_found`                                                                                                           |                                                                                                                                                                                        |

**Can it be taken back.** Pausing, yes. Deleting, no: the run history goes too; only the audit log keeps the traces.

## Seen as a product

1. **Fixed (F-247):** `createSchedule` runs the reason through `resolveExportReason`, so a reason on a non-personal column set is `400 transfer.reason_not_required` at save; firing passes the stored reason only when the set is personal (`src/services/export/schedule.service.ts`, `src/services/export/gate.ts`).
2. **Fixed (F-564):** the body schema asks for `dayOfWeek` when the cadence is `WEEKLY` and `dayOfMonth` when it is `MONTHLY` (`if`/`then`), so a body without it is a 400 naming the field (`src/models/export/export.schemas.ts`).
3. **Fixed (F-248):** a firing calls `requestExport` with `enqueue: false` and runs the job itself, so no queue worker can claim it first (`src/services/export/schedule.service.ts`).
4. **Fixed (F-565):** when the firing's job cannot be queued, `releaseExportRun` deletes the claim and puts `nextRunAt` back to the owed moment, so the next sweep tries again (`src/services/export/schedule.service.ts`, `scanDueExportSchedules`).
5. **Fixed (F-566):** the list and `requireOwnExportSchedule` read one reach (`scheduleOrgScope`), so a schedule the list shows opens, with its runs. Pausing and deleting stay inside the operator's own organization (`requireOwnExportScheduleToWrite`), on purpose, as the comment there records (`src/services/export/schedule.service.ts`).
6. Filters are literal, so a "yesterday" or "this month" schedule does not exist; the file grows or goes stale. Checked: no relative value in the filter schemas.
7. A creator who loses only the list right makes the schedule fail nightly instead of disabling it. Checked.
8. `export_schedule.failing` repeats every night after the third failure. Checked.
9. **Fixed (#349):** a reason is answered as a key with its params and a text in the reader's language, for old rows too (`src/services/export/schedule-reason.ts`). The email about a stopped schedule still carries the English one.
10. **Fixed (#349):** a schedule of a switched-off module is read, paused and deleted by its creator and by whoever may delete destinations (`src/services/export/schedule-access.ts` `mayOpen`).

## Operations told here

| Operation                               | Journey | Scenario                                                                                           |
| --------------------------------------- | ------- | -------------------------------------------------------------------------------------------------- |
| `GET /admin/export-schedules/`          | J1      | [scenario](../../endpoints/scenarios/admin-export-schedules/GET_admin_export-schedules.md)         |
| `POST /admin/export-schedules/`         | J1      | [scenario](../../endpoints/scenarios/admin-export-schedules/POST_admin_export-schedules.md)        |
| `GET /admin/export-schedules/{id}`      | J1      | [scenario](../../endpoints/scenarios/admin-export-schedules/GET_admin_export-schedules_id.md)      |
| `GET /admin/export-schedules/{id}/runs` | J2      | [scenario](../../endpoints/scenarios/admin-export-schedules/GET_admin_export-schedules_id_runs.md) |
| `PATCH /admin/export-schedules/{id}`    | J3      | [scenario](../../endpoints/scenarios/admin-export-schedules/PATCH_admin_export-schedules_id.md)    |
| `DELETE /admin/export-schedules/{id}`   | J3      | [scenario](../../endpoints/scenarios/admin-export-schedules/DELETE_admin_export-schedules_id.md)   |
