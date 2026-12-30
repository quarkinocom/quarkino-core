# Reading reports

A report is a question the instance already knows how to ask: what was sold, what came back, what is owed in tax, which stock does not move. A person chooses a window, a grouping and the report's own filters, reads figures, opens the records behind one figure, compares with an earlier window, and takes the table away as a file. Notes on a period are in [report annotations](report-annotations.md); standing deliveries in [report schedules](report-schedules.md).

## Who, and what must be true first

- A signed-in operator. Each report has its own permission; "Reports" (`/data/reports`) is in the menu if one is allowed. The catalogue, the run and the menu ask the same function [src/services/reports/permission.ts].
- The report's module is on. A report of a switched-off module does not exist.
- Two settings shape every answer: `reports_timezone` (where a day begins) and `instance_calendar` (what a month is) [src/services/settings/report-settings.ts]. See [settings](../04-instance/settings.md).
- Redis holds the answers. Without it, every report is computed each time and a heavy one cannot be followed.

| Report                                                                                              | Permission              | Opens its records        | Personal columns                 |
| --------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------ | -------------------------------- |
| `commerce.revenue_over_time`, `commerce.sales_by_period`, `tax.vat_by_period`                       | `orders.report`         |                          |                                  |
| `commerce.best_sellers`                                                                             | `orders.report`         | `orders.view`            | records: `users.personal.export` |
| `commerce.returns_by_reason`, `commerce.returns_by_product`                                         | `orders.report`         | by reason: `claims.view` |                                  |
| `commerce.margin`                                                                                   | `inventory_cost.report` |                          |                                  |
| `catalog.unsold_stock`, `catalog.unmet_demand`, `catalog.price_history` and the other stock reports | `inventory.report`      |                          |                                  |
| `catalog.block_usage`                                                                               | `content_types.report`  | `content_types.view`     |                                  |
| `content.reading_depth`                                                                             | `content_types.report`  |                          |                                  |
| `people.customer_value`                                                                             | `users.report`          |                          | email, account: `users.export`   |
| `people.cohort_retention`                                                                           | `users.report`          |                          | none                             |
| `people.membership`                                                                                 | `subscriptions.report`  | `subscriptions.view`     | records: `users.personal.export` |
| `links.short_link_campaigns`                                                                        | `links.report`          |                          |                                  |
| `notifications.provider_cost`, `notifications.delivery_analytics`                                   | `notifications.report`  |                          |                                  |

## The map

```mermaid
flowchart TD
  L["GET /admin/reports/ : what I may run"] --> Q["Window, grouping, filters"]
  Q --> H{"Answer already held?"}
  H -->|"yes"| A["200, age shown"]
  H -->|"no, ordinary"| C["Computed now"] --> A
  H -->|"no, heavy"| W["202 with a handle"]
  W --> P["GET /admin/reports/runs/(id)"] --> A
  A --> D["Open one figure: drill-through"]
  A --> N["Notes of the period"]
  A --> E["POST export, or format=csv"]
  E --> J["Export job"]
```

## Journeys

### J1. Read a figure

**Where they are.** Reports, "Revenue over time".

1. `GET /admin/reports/` → the reports, by category, with filter schema, groupings, columns, whether records can be opened, which figures may be watched. The panel draws the form from this: each filter has a `label` and a `description` in the request's language, and `options` where its values are a known list.
2. `GET /admin/reports/{key}` with `from`, `to`, `granularity`, the report's own filters as plain query parameters, perhaps `compare=previous_period` or `previous_year` → rows (paged), series, totals in `meta`, the window in ISO days, the time zone, the calendar, the notes of the period, and `cache`: held or fresh, since when.
3. They press "refresh": `refresh=hard` computes again.

**Result.** A table and a chart, with the moment they describe.

**If, and else.**

| What is different                                                              | Answer                                                                                                                                                    | What the person sees                                                                           | What they can do next              |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------- |
| No report allowed                                                              | `200`, empty; no menu entry                                                                                                                               | Empty page                                                                                     | Ask for a permission               |
| Unknown report, one not allowed, or its module is off                          | `404 report.unknown_report`                                                                                                                               | One answer for all three                                                                       |                                    |
| They hold the report right only for "own" records, and the report has no owner | `403 auth.you_do_not_have_permission_to`                                                                                                                  | In the catalogue, refused when run                                                             | **dead end** without another grant |
| Dates left out                                                                 | `200`                                                                                                                                                     | The report's own default, 30 to 365 days ending today in `reports_timezone`                    |                                    |
| A date that does not exist (30 February)                                       | `400 report.window_date_invalid`                                                                                                                          | Judged in the calendar they named with `windowCalendar`                                        | Correct it                         |
| Wrong shape                                                                    | `400 REQUEST_VALIDATION`                                                                                                                                  |                                                                                                |                                    |
| `from` after `to`                                                              | `422 VALIDATION_FAILED` on `from` (`report.window_reversed`, both days in the message's `from` and `to`)                                                  | The dates are the wrong way round                                                              | Turn them round                    |
| A filter the report does not declare                                           | `400 report.unknown_filter`                                                                                                                               | Named; not ignored; its key in `details.filter`                                                |                                    |
| A filter of the wrong type / a required one missing                            | `400 report.filter_invalid` / `report.filter_required`                                                                                                    | The filter and the report by their labels, and what the value had to be; the keys in `details` |                                    |     |
| A grouping the report does not offer                                           | `200`, in its first grouping                                                                                                                              | Not what they asked; the answer's `granularity` says so                                        | Read it back                       |
| Persian months                                                                 | `calendar=persian`                                                                                                                                        | Different sums, not other labels: a Persian month straddles two others                         |                                    |
| Dates typed in Persian                                                         | `windowCalendar=persian`                                                                                                                                  | The answer's window is in Gregorian ISO days                                                   | The client converts                |
| Several currencies                                                             | a row per currency                                                                                                                                        | Never converted or added                                                                       | Filter by one                      |
| Totals over several currencies in `meta`                                       | 200; `totalsByCurrency` has one total for each, `currency` is null and so are the single figures. `compare=` gives no delta for amounts of two currencies | One line of totals per currency                                                                | Never add them                     |
| `compare` on a report without a time series                                    | `200`, no `comparison`                                                                                                                                    | Silently left out                                                                              |                                    |
| Nothing happened in the window                                                 | `200`, no rows                                                                                                                                            | Empty table                                                                                    |                                    |
| Page past the end                                                              | `200`, no rows                                                                                                                                            |                                                                                                |                                    |
| Between midnight and the zone's offset                                         | `200`                                                                                                                                                     | "Today" is the day in `reports_timezone`, not the UTC day (Seen as a product, 2)               |                                    |
| Labels and descriptions in another language                                    | `200` in the request's language                                                                                                                           | Label, description, columns, series, filters and headings translated (#20 D14)                 | `labelKey` null marks a literal    |
| Session expired                                                                | `401`                                                                                                                                                     | The filters are in the address                                                                 | Sign in                            |
| Second click, a double load                                                    | `200`                                                                                                                                                     | The second reads the held answer, or both compute                                              |                                    |
| Lost network                                                                   | nothing                                                                                                                                                   | A read; asking again is safe                                                                   |                                    |

**What else changes.** A report whose scope is declared "unscoped" writes an audit entry each time it is **computed** (not when served from the held answer). Nothing else.

**Order and time.** A window that has ended is held for 24 hours; one that includes today for the report's own short time. A change in the data it reads invalidates it at once by organization (`src/services/reports/invalidation.ts`). Personal columns are part of the key, so a colleague without the right never gets the held copy of one who has it. **Can it be taken back.** It is a read.

### J2. A heavy question

**Where they are.** Cohort retention over five years. It is the only report that queues: over 400 days.

1. `GET /admin/reports/people.cohort_retention?from=…` → `202 { handle: { id, key, status } }`.
2. `GET /admin/reports/runs/{id}` until `status` is `ready`; the answer then holds the whole `result`.

| What is different                                          | Answer                                                                                                     | What the person sees                                                                                   | Next              |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------- |
| A colleague asks the same                                  | the same handle                                                                                            | One job for both                                                                                       |                   |
| A handle of somebody with other rights                     | `404 report.unknown_report` or `report.run_not_found`                                                      | A handle is not a key                                                                                  |                   |
| The data changed while it ran                              | perhaps `404 report.run_not_found`                                                                         | The question has a new identity                                                                        | Ask again         |
| Six hours passed                                           | `404 report.run_not_found`                                                                                 |                                                                                                        | Ask again         |
| It failed                                                  | `200`, `status: failed`, with the raw error text as `reason`                                               | A technical sentence, untranslated. It may be retried twice by the queue                               | Ask again         |
| The right, or the membership, went before the run started  | the poll: `failed`, with the permission in `reason`                                                        | Rights are asked again in the organisation the run was asked in; nothing is computed                   | Ask for the right |
| They ask again after a failure                             | `202`, `queued`, a new job behind it                                                                       | The failed record is dropped and the run starts again (Seen as a product, 3)                           | Poll              |
| Ready, then the held answer runs out (a window with today) | `GET /admin/reports/{key}`: `202` with the same handle, `queued`; the poll: `queued`, the run queued again | Computed again, then `ready` with the fresh result (Seen as a product, 3)                              | Poll              |
| `refresh=hard`                                             | `202` with the handle, `queued`                                                                            | The held answer is not read, and a ready record is started again, as above (`getReport`, `enqueueRun`) | Poll              |
| `compare`, or notes                                        | not in the run's result                                                                                    | An inline run has them, a queued one does not                                                          |                   |
| The worker is down                                         | `queued`                                                                                                   |                                                                                                        |                   |

### J3. Open the records behind one figure

**Where they are.** Best sellers; 47 units in one cell. Which orders?

1. `GET /admin/reports/{key}/drill-through` with the same window and filters, `cell.<key>=<value>` for every key the report declares, `measure`, and `at` = the `cache.cachedAt` of the answer on the screen.
2. → `reconstructed: true`, the records, paged, and the same number again. Every field of a record is one of `columns`; best sellers' has the buyer's phone beside the email (#358).

**Result.** Exactly the records that make the number they were looking at. If those cannot be had, none.

| What is different                                                  | Answer                                                                                             | What the person sees                                        | Next                |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------- |
| The held answer has gone, or was replaced                          | `200`, `reconstructed: false`, `summary_unavailable`, a sentence                                   | "Run the report again"                                      | J1, then again      |
| Something changed since                                            | `200`, `reconstructed: false`, `figures_disagree`                                                  | Same; the records are withheld                              | J1, then again      |
| The report opens nothing                                           | `404 report.drill_through_unavailable`                                                             |                                                             |                     |
| No right to the records, or to the personal columns of the records | `403 auth.you_do_not_have_permission_to`                                                           | Refused whole; no version without the personal columns      | Ask for the right   |
| Figure, key or cell not declared / incomplete / two values         | `400 report.drill_through_unknown_measure`, `…_unknown_key`, `…_cell_incomplete`, `…_cell_invalid` |                                                             |                     |
| A cell that is not in the answer                                   | `404 report.drill_through_cell_not_found`                                                          |                                                             |                     |
| A cell whose key is empty ("no group")                             | `200`: `cell.<key>=` is the null bucket                                                            | The records of the row with no value (Seen as a product, 5) |                     |
| A fractional or text figure                                        | `200`, `figures_disagree`                                                                          |                                                             |                     |
| A busy shop, an open window                                        | often `reconstructed: false`                                                                       | Each new order invalidates the answer                       | Use an ended window |

**Order and time.** The answer is bound to a moment on purpose: a fresh list under an older number would be a lie.

### J4. Take the table away

1. `POST /admin/reports/{key}/export` with `format`, window, filters, perhaps `columns` and `reason` → `202` with a job, in the same list as every [export](exporting-a-list.md).
2. Or `GET /admin/reports/{key}?format=csv` → the file itself when it is ready in time, else `202` with a job.

| What is different                                                         | Answer                                        | What the person sees                                                                                              |
| ------------------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| A personal column without the right                                       | `403 transfer.personal_columns_refused`       |                                                                                                                   |
| Personal columns included (also by leaving `columns` out), no reason      | `400 transfer.reason_required`                |                                                                                                                   |
| A reason with nothing personal                                            | `400 transfer.reason_not_required`            |                                                                                                                   |
| Unknown or no column                                                      | `400 transfer.unknown_column` / `no_columns`  |                                                                                                                   |
| `format=csv` by someone who may see personal columns                      | `200`, with them                              | The reason is filled in by the system, so this road asks nobody why (Seen as a product, 4)                        |
| The thirty-first `format=csv` in an hour                                  | `429 report.csv_too_often` with `Retry-After` | Counted per operator; the JSON read is not counted                                                                |
| The right to personal columns is lost before it runs                      | `READY`, fewer columns                        | Silently narrower, where a list export fails and a schedule stops                                                 |
| The file broke                                                            | `500` naming the job; cancelled: `409`        |                                                                                                                   |
| `format=csv` with personal columns, and it cannot be recorded who took it | `503 transfer.download_not_recorded`          | No file; try again                                                                                                |
| A heavy report as csv                                                     | `202`                                         | A job; its file is collected by `GET /admin/exports/jobs/{id}/download` ([exporting a list](exporting-a-list.md)) |
| The thirty-first export in an hour                                        | `429`                                         | Shared with list exports; `?format=csv` has its own count of 30 an hour                                           |
| The export job, later                                                     | `GET /admin/exports/jobs/{id}`                |                                                                                                                   |

**What else changes.** Audit entries as for any export.

## Seen as a product

1. Holders of `users.export` see emails in customer value, while every list export asks for `users.personal.export` (src/services/reports/definitions/people.reports.ts:39 against the other reports' `users.personal.export`). Checked; the comment shows it is meant, the difference is an open question.
2. **Fixed (F-568):** with no `to`, `resolveWindow` ends the window on today in `reports_timezone` (`civilDayKey(now, timeZone)`), not on the UTC day (`src/services/reports/report.service.ts`).
3. **Fixed (F-255):** `enqueueRun` returns a record only while it is `queued` or `running`; a `ready` or `failed` one is cleared and the run queued again, under a job id of its own per claim so the queue's kept job does not swallow it; `getReportRun` queues a ready handle whose answer has gone and answers `queued` until the fresh result lands (`src/services/reports/report-jobs.ts`, `src/controllers/reports/report.controller.ts`).
4. **Partly fixed (F-080):** `GET /admin/reports/{key}?format=csv` has its own budget, 30 an hour per operator, then `429 report.csv_too_often` (`REPORT_CSV_LIMIT`, `src/controllers/reports/report.controller.ts`). Kept on purpose: it still writes the fixed reason `RUN_ENDPOINT_REASON` in the caller's name for a personal disclosure, as the comment over that constant and `docs/api-versioning.md` ("Reports: the CSV is metered", Kept on purpose) record.
5. **Fixed (F-569):** an empty `cell.<key>=` is read as the null bucket before `matchesCell` compares it, so the row whose key is null opens (`src/controllers/reports/report.controller.ts`).
6. A failed run shows the raw error text to the operator (src/lib/queue/workers/report-run.worker.ts). Checked.
7. `from` after `to` is refused: `resolveWindow` throws `422` `report.window_reversed` on `from` (src/services/reports/report.service.ts). Checked.
8. An unsupported grouping is replaced here and refused in a schedule. Checked.
9. ~~Labels, descriptions and column names are English only.~~ Closed by #20 D14 (backlog 1474):
   the catalogue, a run, a queued run's result and the drill-through's records answer them in the
   request's language, after the report cache; the catalogue's filters too, each with its
   description and the values it offers. The CSV's column headers stay English (the
   exporters' turn), and so does a schedule's notification, which carries the report's label.

## Operations told here

| Operation                                | Journey | Scenario                                                                                   |
| ---------------------------------------- | ------- | ------------------------------------------------------------------------------------------ |
| `GET /admin/reports/`                    | J1      | [scenario](../../endpoints/scenarios/admin-reports/GET_admin_reports.md)                   |
| `GET /admin/reports/{key}`               | J1, J4  | [scenario](../../endpoints/scenarios/admin-reports/GET_admin_reports_key.md)               |
| `GET /admin/reports/runs/{id}`           | J2      | [scenario](../../endpoints/scenarios/admin-reports/GET_admin_reports_runs_id.md)           |
| `GET /admin/reports/{key}/drill-through` | J3      | [scenario](../../endpoints/scenarios/admin-reports/GET_admin_reports_key_drill-through.md) |
| `POST /admin/reports/{key}/export`       | J4      | [scenario](../../endpoints/scenarios/admin-reports/POST_admin_reports_key_export.md)       |
