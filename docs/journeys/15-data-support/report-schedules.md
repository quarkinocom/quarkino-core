# Report schedules

A report sent to people on its own: the week's revenue to three colleagues on Monday at six. It can also watch one figure and write only when it leaves a band. Unlike an [export schedule](export-schedules.md), it needs no destination and no feature switch, and each recipient gets **their own** file, made with their own rights.

## Who, and what must be true first

- Whoever may run the report may schedule it, and may see, change, pause or delete every schedule of that report in the organization, whoever made it.
- Each recipient must be allowed to run the report too. At most 50.
- Email works, the worker runs, and the panel and the API share `PUBLIC_APP_URL`.

## The map

```mermaid
flowchart TD
  C["Create: report, window length, cadence, recipients, maybe a band"] --> D["Due: sweep every five minutes"]
  D --> G{"Creator still allowed?"}
  G -->|"no"| OFF["Switched off, administrators told"]
  G -->|"yes"| R["For each recipient: allowed? build their file, mail a link"]
  R --> S["SENT, PARTIAL or FAILED"]
  R --> B{"Band set?"}
  B -->|"figure left the band"| AL["Alert, once"]
```

## Journeys

### J1. Set it up

**Where they are.** A report on screen, "Send this regularly".

1. `POST /admin/report-schedules/` with `name`, `reportKey`, `cadence`, `recipientIds`, and perhaps `filters`, `granularity`, `calendar`, `rangeDays` (1 to 3650), `sendAtMinute` (default 360, six in the morning of `reports_timezone`), `dayOfWeek` (Monday when left out), `dayOfMonth` (1 to 28; 1 when left out), `format` (`CSV`, `XLSX`), `anomalyRule` → `201` with `nextRunAt`.
2. `GET /admin/report-schedules/` and `GET /admin/report-schedules/{id}` → with who made it and who gets it.

**Result.** The first run is the next matching moment. The window is relative: the last `rangeDays` days **ending yesterday**.

**If, and else.**

| What is different                                             | Answer                                                                                                                                                            | What the person sees                                                                          | Next          |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------- |
| None yet                                                      | `200`, empty                                                                                                                                                      |                                                                                               |               |
| Unknown report, or not theirs                                 | `404 report.unknown_report`                                                                                                                                       |                                                                                               |               |
| A bad filter                                                  | `400 report.unknown_filter` / `filter_invalid` / `filter_required`                                                                                                |                                                                                               |               |
| A grouping it lacks                                           | `400 report_schedule.unsupported_granularity`                                                                                                                     |                                                                                               |               |
| No recipient                                                  | `400 REQUEST_VALIDATION` (or `report_schedule.no_recipients`)                                                                                                     |                                                                                               |               |
| A recipient who may not run it, or does not exist             | `400 report_schedule.recipient_not_permitted`                                                                                                                     | The account id, not a name                                                                    | Remove them   |
| Same recipient twice                                          | `201`                                                                                                                                                             | Counted once                                                                                  |               |
| A recipient of another organization who holds the right there | `201`                                                                                                                                                             | They will get **this** organization's figures (Seen as a product, 4)                          |               |
| The same schedule exists, under any name                      | `409 report_schedule.duplicate`, naming its id                                                                                                                    |                                                                                               | Open that one |
| A weekly body with a day of the month                         | `201`, the day dropped                                                                                                                                            | The answer shows null                                                                         |               |
| Day 29 to 31                                                  | `400 REQUEST_VALIDATION`                                                                                                                                          |                                                                                               | 28            |
| A band on a report with nothing to watch                      | `400 report_schedule.anomaly_not_supported`                                                                                                                       | Three reports have figures to watch: revenue over time, returns by reason, delivery analytics |               |
| A wrong band                                                  | `400 report_schedule.anomaly_unknown_metric`, `…_unknown_comparison`, `…_unknown_re_alert`, `…_unknown_field`, `…_band_invalid`, `…_band_empty`, `…_rule_invalid` | Which part                                                                                    |               |
| Second click                                                  | `409`                                                                                                                                                             | The first is there                                                                            |               |
| Session expired                                               | `401`                                                                                                                                                             |                                                                                               |               |

**What else changes.** Nobody is told they were made a recipient. No audit entry is written. **Can it be taken back.** J3.

### J2. It arrives, or it does not

**Where they are.** A recipient's mailbox; later, the schedule's history.

1. The sweep claims the due moment once and moves `nextRunAt`. The creator's right is asked again: gone → the schedule is **switched off** and administrators get `report_schedule.disabled`.
2. For each recipient: their right is asked; their own export is built; `report_schedule.delivered` goes to their address in their language, with a download link.
3. They click: the link is `<PUBLIC_APP_URL>/admin/exports/download/<token>`. It works only in a browser already signed in to the back office as that person, for the retention days.
4. `GET /admin/report-schedules/{id}/runs` → the last 50, paged: `SENT`, `PARTIAL`, `FAILED`, `SKIPPED`, how many delivered and refused, and why.

**If, and else.**

| What is different                                     | What happens                                                                                           | Who knows                                                                |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| A recipient lost the right                            | refused, the others get theirs: `PARTIAL`                                                              | administrators by `report_schedule.failed`; the recipient hears nothing  |
| Every one refused                                     | `FAILED`; stays on, tries again at the next moment                                                     | administrators, every time                                               |
| A recipient **may** see the report's personal columns | refused, always, with `transfer.reason_required` (Seen as a product, 1)                                | administrators                                                           |
| The worker takes the job first                        | that recipient is refused though the file exists (Seen as a product, 2)                                | administrators                                                           |
| Not signed in when clicking                           | `401`, a bare answer                                                                                   | They sign in and click again; the panel is not between them and the link |
| Forwarded to a colleague                              | `403 transfer.download_refused`                                                                        |                                                                          |
| After the retention days                              | `404 transfer.download_expired`                                                                        |                                                                          |
| A recipient with no email, only a phone               | the event is an email event; _unverified_ what is sent                                                 |                                                                          |
| No rows                                               | `SENT`, a file with a header                                                                           |                                                                          |
| A recipient whose right covers only their own records | their own figures, or refused                                                                          | Each file can differ                                                     |
| The report's module is off                            | `SKIPPED`, stays on                                                                                    | nobody                                                                   |
| The worker was down for days                          | each missed moment fires, five minutes apart, **with the window ending yesterday of the day it fires** | the same mail several times                                              |
| Email is down                                         | counted as delivered; the log of [messages](../14-messaging/delivery-log-and-tracking.md) tells        | `SENT`                                                                   |
| The creator's account is deleted                      | its schedules are deleted with it (foreign key, cascade)                                               | nobody, the recipients included                                          |

**The band.** After delivery, the creator's figures for the window are compared with the previous period or year. Outside the band: every recipient who still may run the report gets `report_schedule.anomaly`, **once**; while it stays outside, silence. No baseline, or a baseline of zero: nothing. It is evaluated with the **creator's** scope and sent to all, so a recipient with a narrower scope reads a figure that is not theirs.

### J3. Change, pause, end

1. `PUT /admin/report-schedules/{id}` → the whole schedule again, recipients replaced → `200`. `nextRunAt` is recalculated; a switched-off one stays off.
2. `PATCH /admin/report-schedules/{id}/enabled` `{ enabled }` → `200`. Off: "switched off by an operator". On: counted from now.
3. `DELETE /admin/report-schedules/{id}` → `204`, with its history.

| What is different                            | Answer                                                                  | What happens                                                    |
| -------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------- |
| Another organization, or they may not run it | `404 report_schedule.not_found`                                         | In the cross-organization list it is shown, then 404            |
| A field left out of the PUT                  | `200`, back to its default                                              | A partial edit loses the rest: six in the morning, CSV, no band |
| A recipient lost the right meanwhile         | `400 report_schedule.recipient_not_permitted`                           | Nothing else can be edited until they are removed               |
| It becomes equal to another                  | `409 report_schedule.duplicate`                                         |                                                                 |
| The report is no longer installed            | its creator may read, pause and delete; others `404`; enabling is `404` |                                                                 |
| Two people edit                              | the last wins                                                           | No warning; the creator's rights still carry it                 |
| A run is in progress                         | that run sends to the old list                                          |                                                                 |
| Enabled again after a lost right             | `200`                                                                   | The next firing switches it off again                           |

**Can it be taken back.** Pausing, yes. Deleting, no. What was mailed stays mailed; the links die with the files.

## Seen as a product

1. **Found:** a recipient who holds the personal-column right never receives a report that has personal columns. Firing asks for "all columns" with no reason (src/services/reports/schedule.service.ts, `requestReportExport` with `columns: null, reason: null`), which for that person includes the personal ones and is refused with `transfer.reason_required` (src/services/reports/report-export.service.ts). The more a person may see, the less they get. Affects `people.customer_value`. Checked by reading.
2. **Found:** the same race as export schedules: the job is queued and run inline; if the queue's worker claims it first, `runReportExport` returns without a token and the recipient is counted as refused (src/services/reports/schedule.service.ts:610-620). Checked by reading.
3. **Found:** the alert promises "You will hear next when it comes back inside" (src/services/notifications/events/report.events.ts, default body) and nothing is sent for `RECOVERED` (src/services/reports/schedule.service.ts, `evaluateAndAlert` returns unless `ALERTED`). Checked.
4. **Found:** recipients are checked for the right, not for membership of the schedule's organization; the file is built with the schedule's organization and the recipient's rights (src/services/reports/schedule.service.ts, `assertWritable` and the firing loop). Checked by reading; `resolvePermissions` was not traced for a cross-organization account.
5. **Found:** an alert carries the creator's figure to recipients whose scope is narrower (src/services/reports/schedule.service.ts, `evaluateAndAlert`). Checked.
6. The link goes to the API itself. A person not signed in gets an error body, not the sign-in page. Checked: the route is under the authenticated admin scope.
7. No audit for creating, changing or deleting a standing disclosure, while export schedules write it. Checked: no `recordAudit` in the service or controller.
8. Reasons of runs and of disabling are English sentences and hold recipients' email addresses. Checked.
9. Nobody learns they were added, and a recipient cannot unsubscribe: they must ask someone with the report's right. Checked: no such operation.

## Operations told here

| Operation                                    | Journey | Scenario                                                                                                |
| -------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------- |
| `GET /admin/report-schedules/`               | J1      | [scenario](../../endpoints/scenarios/admin-report-schedules/GET_admin_report-schedules.md)              |
| `POST /admin/report-schedules/`              | J1      | [scenario](../../endpoints/scenarios/admin-report-schedules/POST_admin_report-schedules.md)             |
| `GET /admin/report-schedules/{id}`           | J1      | [scenario](../../endpoints/scenarios/admin-report-schedules/GET_admin_report-schedules_id.md)           |
| `GET /admin/report-schedules/{id}/runs`      | J2      | [scenario](../../endpoints/scenarios/admin-report-schedules/GET_admin_report-schedules_id_runs.md)      |
| `PUT /admin/report-schedules/{id}`           | J3      | [scenario](../../endpoints/scenarios/admin-report-schedules/PUT_admin_report-schedules_id.md)           |
| `PATCH /admin/report-schedules/{id}/enabled` | J3      | [scenario](../../endpoints/scenarios/admin-report-schedules/PATCH_admin_report-schedules_id_enabled.md) |
| `DELETE /admin/report-schedules/{id}`        | J3      | [scenario](../../endpoints/scenarios/admin-report-schedules/DELETE_admin_report-schedules_id.md)        |
