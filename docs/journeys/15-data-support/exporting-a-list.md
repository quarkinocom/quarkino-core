# Exporting a list

A back-office person takes a list out of the system as a file: the customers, the orders, the prices, the audit log. Every file is a **job**: asked for now, built by the worker, kept for a few days, collected once or many times by the one person who asked. This page is also where every other job (an import, a report file, a scheduled run) shows its state.

## Who, and what must be true first

- A signed-in operator. The routes carry no permission of their own; each **exporter** (the thing that knows one list) carries one, and the same check decides the menu, the catalogue and the request [src/services/export/registry.ts, gate.ts].
- "Exports" appears in the menu (`/data/exports`) if at least one exporter is allowed [src/services/admin-nav/nav-items.ts].
- The worker process is running and an object store is configured. With the worker down the job stays `QUEUED`.
- Columns that name people need a second permission, and a written reason.

| Exporter                                  | To export              | List scope taken from | Personal columns              | Things to know                                                                                                                                           |
| ----------------------------------------- | ---------------------- | --------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `people.customers`                        | `users.export`         | `users.list`          | `users.personal.export`       | Filters by status and dates; saved views of users; the default address in 13 columns, behind the personal-data right (#66); one column per profile field |
| `people.of_organization`                  | `users.export`         | `users.list`          | `users.personal.export`       | The [acting organisation's people](../02-people/people-of-an-organisation.md) J3; the search `q`; saved views of `people`                                |
| `system.audit_logs`                       | `audit.export`         | `audit.list`          | `users.personal.export`       | [Audit log](../03-governance/audit-log.md)                                                                                                               |
| `content.entries`                         | `content_types.export` | the entry list        |                               | One content type at a time; the type's own fields are columns                                                                                            |
| `catalog.prices`                          | `content_types.export` |                       |                               | Amounts in minor units                                                                                                                                   |
| `catalog.units`                           | `inventory.export`     |                       |                               | [Variants](../09-catalogue/variants-and-units.md)                                                                                                        |
| `inventory.stock_movements`               | `inventory.export`     |                       |                               | Cost columns only with the cost permission; [the ledger](../09-catalogue/stock-movements.md)                                                             |
| `commerce.orders`, `commerce.order_lines` | `orders.export`        | the order list        |                               | Saved views of orders; tax columns are per instance                                                                                                      |
| `engagement.form_submissions`             | `submissions.export`   |                       | `submissions.personal.export` | The filter `formId` is required                                                                                                                          |
| `seo.redirects`                           | `links.export`         |                       |                               | [Redirects](../07-site/redirects.md)                                                                                                                     |
| `geo.divisions`                           | `divisions.export`     | `divisions.list`      |                               | [Places](../04-instance/places.md) J8                                                                                                                    |

Reports are exported through the same jobs, from their own page: [reading reports](reading-reports.md).

## The map

```mermaid
flowchart TD
  C["GET /admin/exports/ : the exporters I may run"] --> F["Choose format, columns, filters or a saved view or a preset"]
  F --> P{"Personal columns included?"}
  P -->|"yes"| R["Write a reason"]
  P -->|"no"| Q
  R --> Q["POST /admin/exports/ : 202 QUEUED"]
  Q --> W["Worker claims it: RUNNING"]
  W -->|"rows written"| OK["READY, file kept 7 days"]
  W -->|"anything broke"| BAD["FAILED"]
  W -->|"cancel seen between pages"| X["CANCELLED"]
  W -->|"still RUNNING after two hours, hourly sweep"| BAD
  OK --> D["Download by token"]
  OK -->|"days are over, hourly sweep"| G["File purged, row stays"]
```

## Journeys

### J1. Take a list out as a file

**Where they are.** Back office, "Exports". They want last month's customers in a spreadsheet.

1. `GET /admin/exports/` → every exporter this person may run: key, label, description, columns, whether a column is personal, `mayIncludePersonal`, the filter schema, the four formats `csv`, `xlsx`, `jsonl`, `json`, and `savedViewResource`: the list whose saved views it takes (`savedViewId`), null where it takes none. An exporter they may not run is simply not there. A column that needs a permission they lack (a cost, for example) is not there either.
2. They choose a format, tick columns, fill the filters. Filters are typed by the exporter's own schema, each with a `label` in the request's language: an unknown name is refused, not ignored.
3. They may have ticked a personal column (email, phone). The screen asks for a reason, 3 to 500 characters.
4. `POST /admin/exports/` → `202 { job }`, status `QUEUED`, always, even for ten rows.
5. `GET /admin/exports/jobs/{id}` every few seconds: `progress`, `rowCount`, then `READY` with `fileName`, `sizeBytes`, `expiresAt`. Nothing is pushed and no message is sent; polling is the only way to know.
6. `GET /admin/exports/jobs/{id}/download` → the file, as an attachment, named like `customers-2026-11-30.csv`. This is how the panel collects what the worker built: the link's token reaches only the runner that built the file, so a queued export is collected by its job instead. Only the operator who requested it may; another operator's job, or an import's, is the `404 transfer.not_found` an unknown id gets, one not finished is `403 transfer.download_refused` and a file past its days is `404 transfer.download_expired`.

**Result.** A file of exactly the rows this person may list, in exactly the columns they may see. The audit log holds the request, the personal disclosure with its reason (a separate entry), the completion with the row count, and each download.

**If, and else.**

| What is different                                                        | Answer                                                                                             | What the person sees                                                                                       | What they can do next                                    |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| No exporter is allowed                                                   | `200`, empty list; the menu entry is gone                                                          | An empty page if they typed the address                                                                    | Ask for a permission                                     |
| `definitionKey` is unknown, or not theirs                                | `404 transfer.unknown_definition`                                                                  | The same answer for both, on purpose                                                                       | Reload the catalogue                                     |
| They may export but not list that model                                  | `403 transfer.export_forbidden`                                                                    | Refusal                                                                                                    | Ask for the list permission                              |
| Their list right is "own records only" on a model that has no owner      | `403 transfer.export_scope_unsupported`                                                            | Refusal                                                                                                    | **dead end** without another grant                       |
| A personal column without the personal permission                        | `403 transfer.personal_columns_refused`                                                            | Nothing is queued                                                                                          | Untick it                                                |
| A gated column (cost) without its permission                             | `403 transfer.column_forbidden`                                                                    | Nothing is queued                                                                                          | Untick it                                                |
| Columns left out altogether, and they hold the personal permission       | `400 transfer.reason_required`                                                                     | "Everything I may have" includes the personal ones, so a reason is owed                                    | Give a reason, or name columns                           |
| A reason given, no personal column chosen                                | `400 transfer.reason_not_required`                                                                 | Refused: a reason in the log must mean something                                                           | Clear the field                                          |
| Empty column list, or a column that does not exist                       | `400 transfer.no_columns` / `transfer.unknown_column`                                              | The column is named                                                                                        | Correct it                                               |
| Unknown, missing or mistyped filter                                      | `400 transfer.unknown_filter` / `missing_filter` / `invalid_filter`                                | The filter is named by its label, its key in `details.filter`                                              | Correct it                                               |
| Form submissions without a form                                          | `400 transfer.missing_filter`                                                                      | "Form"                                                                                                     | Choose the form                                          |
| Filters and a saved view together                                        | `400 transfer.filters_and_saved_view`                                                              | One or the other                                                                                           | Drop one                                                 |
| A saved view in the named shape                                          | 202: its `filters` are the file's; its `sort` and `columns` are the screen's                       |                                                                                                            |                                                          |
| A saved view of another list, or one whose stored query no longer parses | `400 transfer.saved_view_wrong_resource` / `saved_view_query_invalid`                              |                                                                                                            | Fix it in [saved views](../03-governance/saved-views.md) |
| A saved view that is deleted or not shared with them                     | `404 transfer.saved_view_not_found`                                                                |                                                                                                            | Choose another                                           |
| A preset and a column list together, or a preset of another exporter     | `400 transfer.preset_and_columns` / `preset_wrong_exporter`                                        |                                                                                                            | See [export presets](export-presets.md)                  |
| A preset whose columns have all gone                                     | `400 transfer.preset_no_columns`                                                                   |                                                                                                            | Edit the preset                                          |
| A fourth format                                                          | `400 transfer.unknown_format`                                                                      |                                                                                                            |                                                          |
| More than 30 exports in an hour                                          | `429` with a wait                                                                                  | The metered tier counts per operator, shared with report exports                                           | Wait                                                     |
| Second click on "Export"                                                 | `202`, a second job                                                                                | Two identical files are built. Nothing recognises the repeat                                               | Cancel one                                               |
| The network drops after the click                                        | The job may exist                                                                                  | It is in the jobs list                                                                                     | Look there before asking again                           |
| Session expired                                                          | `401`                                                                                              | Sign-in; the form is lost unless the client kept it                                                        | Start again                                              |
| No row matches                                                           | `READY`, `rowCount` 0                                                                              | A file with only a header                                                                                  |                                                          |
| An export made from a saved view                                         | `savedView` `{id, name}` on the job                                                                | A link back to the view; no name once it is deleted or not shared                                          |                                                          |
| The person works in Persian, or any right-to-left language               | The catalogue's names, descriptions, columns and filters in Persian; the file's headers in English | The file is the same in every language (#20 D14): an import matches on its header, and `key` joins the two | Rename in the spreadsheet                                |
| Amounts                                                                  | Minor units beside a currency code                                                                 | 1250 for 12.50; a spreadsheet that totals the column mixes currencies                                      | Filter by currency first                                 |

**What else changes.** An audit entry per step; the quota counter (J4). Nothing in the exported records.

**Order and time.** The worker asks the permissions **again** when it starts, as a request would, in the organisation the job was asked in: a right taken away between the request and the run, the one to the personal columns included, or a membership suspended, lapsed or ended, turns the job `FAILED` with `errorKey` `transfer.export_forbidden` instead of leaking. What the person holds at the root does not stand in for it. Rows are read in pages of 500, ordered by key, while the world moves: a record created behind the cursor is missed, one changed ahead of it is written in its new form. There is no snapshot. The cut is by live data and not by the minute the button was pressed.

**Can it be taken back.** Cancel (J3) while it runs. Once collected, a file is gone from our hands; only the log remembers it. Nobody can delete a `READY` file before its day.

### J2. Come back for a file, or see what happened to it

**Where they are.** Exports, the "My jobs" list, perhaps days later.

1. `GET /admin/exports/jobs` → own jobs only, newest first, paged, filter `status`. It mixes directions: exports, imports and report files, and each nightly run of a schedule this person created.
2. `GET /admin/exports/jobs/{id}` → one job. Here and on the list, `applyMode` says how an import was applied (`all_or_nothing`, `best_effort`), null on an export and until an apply has ended. `errorKey` when it failed; `expiresAt`; `filePurgedAt` when the file has been removed. An import job read here also carries `importPreview` (its last preview's summary) and `importResult` (what its apply did), which is how a run with `?background=true` is read back ([imports](imports.md) J2); both are null on an export, and neither is on the list.
3. `GET /admin/exports/jobs/{id}/download` → the file again, as often as wanted until it expires. Each time is an audit entry; when it cannot be written and the file has personal columns, 503 `transfer.download_not_recorded` and no file: try again. (`GET /admin/exports/download/{token}` is the same file by the link a runner returned, which a report schedule mails.)

**Result.** They collect it or ask again.

**If, and else.**

| What is different                                | Answer                                                            | What the person sees                                                                              | What they can do next                                                     |
| ------------------------------------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| No jobs yet                                      | `200`, empty page                                                 | Empty list                                                                                        | J1                                                                        |
| A colleague's job id, or a wrong one             | `404 transfer.not_found`                                          | The same answer for both                                                                          | Nothing: jobs are private even from an administrator                      |
| A colleague's download link, or a job not ready  | `403 transfer.download_refused`                                   | One answer for unknown, not yours and not ready                                                   | Ask for your own                                                          |
| The time is over                                 | `404 transfer.download_expired`                                   |                                                                                                   | Run the export again                                                      |
| Time over, but the hourly sweep has not come yet | `404` as well                                                     | The file still exists, nobody can reach it                                                        |                                                                           |
| The job failed                                   | `status: FAILED`, `errorKey: transfer.failed_unknown`             | One key for every cause but a stalled run and a right that has gone (`transfer.export_forbidden`) | Try again; **dead end** for a real fault: no detail anywhere in the panel |
| The worker died in the middle                    | `RUNNING`, then `FAILED` with `errorKey: transfer.failed_stalled` | The hourly sweep ends a job `RUNNING` for more than two hours (Seen as a product, 3)              | Ask again                                                                 |
| Page number past the end                         | `200`, empty                                                      |                                                                                                   |                                                                           |

**What else changes.** A download writes audit. **Order and time.** Lifetime is the setting `export_file_retention_days` (default 7, at least 1), read when the file is built: changing the setting does not move files already built. The sweep runs hourly, 200 files a run [src/services/export/retention.ts]. **Can it be taken back.** A purged file does not come back; the row stays as history.

### J3. Change one's mind while it runs

1. `POST /admin/exports/jobs/{id}/cancel` → `200 { cancelled: true }` for a job `QUEUED` or `RUNNING`; `200 { cancelled: false }` for one already finished.
2. The flag is read by the worker between pages. The job turns `CANCELLED`; no object was ever stored, because the partial file lived on scratch disk.

**If, and else.**

| What is different                         | Answer                                  | What happens                                                                                                              |
| ----------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Somebody else's job                       | `404 transfer.not_found`                |                                                                                                                           |
| Cancelled after the last page was written | `cancelled: true`                       | The job may still end `READY`; `true` means "asked", not "stopped"                                                        |
| A `RUNNING` job with no living worker     | `cancelled: true`                       | Nobody reads the flag; the hourly sweep ends it `FAILED` (`transfer.failed_stalled`) after two hours                      |
| An import, from the same list             | as [its own cancel](imports.md) answers | A running one is stopped as an import is; an uploaded or a previewed one is `cancelled: false` and stays as it was (#274) |
| Second click                              | `200` again                             | Nothing more                                                                                                              |

**Can it be taken back.** No. Ask again; the rows will be today's.

### J4. How much has gone out

**Where they are.** The quota line on the exports page, or a supervisor looking at a colleague.

1. `GET /admin/exports/quota` → rows taken in the rolling window, the ceiling, the days. `export_quota_rows` (default 10 000) over `export_quota_period_days` (default 30); both are [settings](../04-instance/settings.md). `requestLimit` is another limit, and it does refuse: how many exports one operator may ask for in an hour, past which the request is 429.
2. With `ownerId` of another operator: needs `supervision.list`.

**Result.** A number. It **never refuses** an export: the quota is a tripwire. The first export past the ceiling in each fixed period writes an audit entry and tells the administrators (`ops.export_quota.exceeded`), once per operator per period [src/services/export/quota.ts].

**If, and else.**

| What is different                     | Answer                           | What the person sees                                                 |
| ------------------------------------- | -------------------------------- | -------------------------------------------------------------------- |
| Another operator, without supervision | `403 authz.supervision_required` |                                                                      |
| Already over                          | `200`, and `POST` still `202`    | No wall, no slow-down                                                |
| A nightly schedule they created       | counted in                       | A schedule of 400 rows alone takes the default quota up over a month |
| Failed and cancelled jobs             | not counted                      | Only `READY` files are                                               |

**Order and time.** The sum looks back from now (rolling); the alarm is deduplicated by a fixed bucket. The two windows do not line up, so a second alarm can come days after the first for the same rows.

## Seen as a product

1. **Fixed (F-249):** a file the worker built is collected by its job id: `GET /admin/exports/jobs/{id}/download` (`downloadExportJob`, src/controllers/export/export.controller.ts) resolves it for the requester through `resolveDownloadByJob` (src/services/export/export.service.ts).
2. No notice on ready or failed. A person waiting for a long file must keep the page open. Checked: no `notify` call in the run path.
3. **Fixed (F-567):** the transfer worker's hourly sweep runs `failStuckTransfers`, which ends a job `RUNNING` for more than two hours as `FAILED` with `errorKey` `transfer.failed_stalled`; it does not re-queue it (`src/services/export/stuck-transfers.ts`, `src/lib/queue/workers/transfer-run.worker.ts`). It ends a stalled import the same way ([imports](imports.md), Seen as a product 13).
4. The catalogue does not list late columns (profile fields, form fields, a type's own fields, taxes), although the request accepts them. A screen built from the catalogue alone cannot offer them. Checked [src/services/export/registry.ts].
5. The catalogue does not say which saved-view resource an exporter accepts; the screen has to know. Checked.
6. A withdrawn right reads `transfer.export_forbidden` (an import's, `transfer.import_forbidden`) and a stalled run `transfer.failed_stalled` (#222). Every other failure still reads `transfer.failed_unknown`: "the store was full" and a fault of ours look the same. Checked.
7. Headers are English labels in every language. Files for people who read right to left get English headers. Checked; now deliberate (#20 D14, backlog 1474): the catalogue answers in the reader's language, while the file keeps the header an import matches on.
8. The reason is refused when not needed. A form that always sends its text field is refused for ordinary lists. Checked; deliberate.

## Operations told here

| Operation                               | Journey | Scenario                                                                                  |
| --------------------------------------- | ------- | ----------------------------------------------------------------------------------------- |
| `GET /admin/exports/`                   | J1      | [scenario](../../endpoints/scenarios/admin-exports/GET_admin_exports.md)                  |
| `POST /admin/exports/`                  | J1      | [scenario](../../endpoints/scenarios/admin-exports/POST_admin_exports.md)                 |
| `GET /admin/exports/jobs`               | J2      | [scenario](../../endpoints/scenarios/admin-exports/GET_admin_exports_jobs.md)             |
| `GET /admin/exports/jobs/{id}`          | J1, J2  | [scenario](../../endpoints/scenarios/admin-exports/GET_admin_exports_jobs_id.md)          |
| `GET /admin/exports/download/{token}`   | J1, J2  | [scenario](../../endpoints/scenarios/admin-exports/GET_admin_exports_download_token.md)   |
| `GET /admin/exports/jobs/{id}/download` | J1, J2  | [scenario](../../endpoints/scenarios/admin-exports/GET_admin_exports_jobs_id_download.md) |
| `POST /admin/exports/jobs/{id}/cancel`  | J3      | [scenario](../../endpoints/scenarios/admin-exports/POST_admin_exports_jobs_id_cancel.md)  |
| `GET /admin/exports/quota`              | J4      | [scenario](../../endpoints/scenarios/admin-exports/GET_admin_exports_quota.md)            |
